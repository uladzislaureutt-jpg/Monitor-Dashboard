import { isShareLink } from "./attribution.ts";
import { metadataPage, plain, publicArticleUrl, publicSourceUrl, publicationDate, readPage, readTelegramPost, redirectedToHome, telegramChannelKey, telegramPostKey, urlKey, type Candidate, type Page } from "./core.ts";
import { matchesEvent } from "./safety.ts";
import { downloadHtml, type Progress } from "./transport.ts";
import { once, type AccessAttempt, type TraceSession } from "./recovery.ts";

export const telegramActor = "innolabs~telegram-scraper";
export const telegramBuild = "0.1.6";
export const webActor = "apify~cheerio-scraper";
export const webBuild = "3.0.24";
const maxBody = 900_000;
const blocked = /(?:access denied|verify (?:that )?you are human|just a moment|captcha|request blocked|доступ ограничен)/i;
const terminal = new Set(["SUCCEEDED", "FAILED", "TIMED-OUT", "ABORTED"]);
const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const signal = (deadline: number, milliseconds = 9500) => AbortSignal.timeout(Math.max(1, Math.min(milliseconds, deadline - Date.now())));

export function accessConfigured() {
  return { telegram: Boolean(Deno.env.get("APIFY_API_KEY") || Deno.env.get("APIFY_TOKEN")),
    web: Deno.env.get("EVENT_WEB_APIFY_ENABLED") === "true" && Boolean(Deno.env.get("APIFY_API_KEY") || Deno.env.get("APIFY_TOKEN")),
    brightRead: Deno.env.get("EVENT_BRIGHT_READ_ENABLED") === "true" && Boolean(Deno.env.get("EVENT_BRIGHT_DATA_API_KEY") || Deno.env.get("BRIGHT_DATA_API_KEY")), archive: true };
}

async function boundedText(response: Response) {
  if (!response.body) return "";
  const reader = response.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > maxBody) throw Error("response_too_large"); parts.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const out = new Uint8Array(size); let offset = 0; for (const part of parts) { out.set(part, offset); offset += part.length; }
  return new TextDecoder().decode(out);
}
async function apify(path: string, deadline: number, body?: unknown) {
  const key = Deno.env.get("APIFY_API_KEY") || Deno.env.get("APIFY_TOKEN");
  const r = await fetch("https://api.apify.com/v2/" + path, { method: body ? "POST" : "GET", redirect: "error", signal: signal(deadline),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!r.ok) { await r.body?.cancel(); throw Error("apify_http_" + r.status); }
  return JSON.parse(await boundedText(r));
}

export function telegramRecord(row: Record<string, unknown>, requested: Candidate): Page | null {
  const url = publicArticleUrl(row.url), wanted = telegramPostKey(requested.url);
  if (!url || !wanted || telegramPostKey(url) !== wanted || row.type !== "message") return null;
  const date = publicationDate(row.date);
  const text = typeof row.text === "string" ? row.text.slice(0, 24000) : "";
  if (!date || text.length < 20 || blocked.test(text.slice(0, 300)) || row.isContentHidden === true) return null;
  const html = typeof row.textHtml === "string" && row.textHtml.length < 100000 ? row.textHtml : escape(text);
  const page = readTelegramPost(`<div data-post="${escape(wanted)}"><a class="tgme_widget_message_owner_name">${escape(row.channelTitle || row.channelUsername)}</a><div class="tgme_widget_message_text">${html}</div><a class="tgme_widget_message_date" href="${escape(url)}"><time datetime="${escape(date)}"></time></a></div>`, requested.url, { url: requested.url });
  if (!page) return null;
  // API-supplied text and its HTML must agree. Formatting is optional, content identity is not.
  if (plain(page.text, 24000) !== plain(text, 24000)) return null;
  for (const value of Array.isArray(row.links) ? row.links.slice(0, 30) : []) {
    const link = publicSourceUrl(value);
    if (!link || isShareLink(link) || page.links.some(item => urlKey(item.url) === urlKey(link))) continue;
    page.links.push({ url: link, label: link, evidence: `Telegram · links: ${link}`, kind: "source_link" });
  }
  const forwarded = row.forwardedFrom && typeof row.forwardedFrom === "object" ? row.forwardedFrom as Record<string, unknown> : null;
  const origin = row.isForwarded === true && forwarded ? publicArticleUrl(forwarded.url) : null;
  if (origin && telegramPostKey(origin) && telegramPostKey(origin) !== wanted) page.links.push({ url: origin,
    label: plain(forwarded?.name || forwarded?.username) || origin,
    evidence: `Telegram · forwardedFrom.url: ${origin}`, kind: "citation" });
  page.authors = [plain(row.author || row.senderName) || page.publisher];
  page.updated = publicationDate(row.editDate || row.editedAt);
  if (page.updated) page.updateEvidence = "Telegram · editDate";
  page.edited = row.isEdited === true;
  page.publicationEvidence = "Telegram API сборщика · date";
  return page;
}

async function apifyReserve(candidate: Candidate, deadline: number, session: TraceSession, save: () => Promise<void>, through: string | null, from: string | null, context?: { topic: string; variants: string[] }) {
  const channel = telegramChannelKey(candidate.url);
  const isTelegram = Boolean(channel || telegramPostKey(candidate.url));
  const actor = isTelegram ? telegramActor : webActor, build = isTelegram ? telegramBuild : webBuild;
  const attempts = session.diagnostics.access;
  let attempt = attempts.find(a => a.route === "apify" && urlKey(a.url) === urlKey(candidate.url));
  if (!attempt) {
    if (attempts.filter(a => a.route === "apify").length >= 3) return null;
    attempt = { url: candidate.url, route: "apify", actor, status: "starting" }; attempts.push(attempt); await save();
  }
  if (attempt.status === "starting") {
    try {
      const run = await once(session, "apify-start:" + urlKey(candidate.url), save, () => apify(
        `acts/${actor}/runs?build=${build}&timeout=45&memory=256&maxTotalChargeUsd=0.01&waitForFinish=0`, deadline,
        isTelegram ? { channels: [channel ? "https://t.me/" + channel : candidate.url], maxMessagesPerChannel: channel ? 20 : 1, maxItems: channel ? 20 : 1, includeChannelInfo: false,
          // Filter the bounded date window locally using complete post text across languages.
          ...(channel && from ? { newerThan: from + "T00:00:00+03:00" } : {}),
          ...(channel && through ? { olderThan: through + "T23:59:59.999+03:00" } : {}) } : {
          startUrls: [{ url: candidate.url }], linkSelector: "", maxRequestsPerCrawl: 1, maxRequestRetries: 0, maxConcurrency: 1,
          proxyConfiguration: { useApifyProxy: true },
          pageFunction: 'async function pageFunction(context) { return { requestedUrl: context.request.url, url: context.request.loadedUrl || context.request.url, html: String(context.body || "").slice(0, 600000) }; }',
        }));
      const data = run?.data;
      if (!/^[A-Za-z0-9]{10,30}$/.test(data?.id) || !/^[A-Za-z0-9]{10,30}$/.test(data?.defaultDatasetId)) throw Error("apify_format");
      attempt.runId = data.id; attempt.datasetId = data.defaultDatasetId; attempt.status = "pending"; await save();
    } catch (error) { attempt.status = error instanceof Error && /^apify_http_4\d\d$/.test(error.message) ? "failed" : "uncertain";
      attempt.reason = error instanceof Error && /^apify_\w+$/.test(error.message) ? error.message : "dispatch_outcome_unknown"; await save(); return null; }
  }
  if (attempt.status !== "pending" || !attempt.runId || !attempt.datasetId || deadline - Date.now() < 2500) return null;
  try {
    const run = await apify(`actor-runs/${attempt.runId}?waitForFinish=1`, deadline);
    if (typeof run.data?.usageTotalUsd === "number") attempt.costUsd = run.data.usageTotalUsd;
    if (!terminal.has(run.data?.status)) return null;
    const rows = await apify(`datasets/${attempt.datasetId}/items?limit=${channel ? 20 : 1}`, deadline);
    let page: Page | null = Array.isArray(rows) && isTelegram && !channel ? rows.map(row => telegramRecord(row, candidate)).find(Boolean) || null : null;
    if (!isTelegram && Array.isArray(rows)) {
      const row = rows.find(row => publicArticleUrl(row.requestedUrl) && urlKey(row.requestedUrl) === urlKey(candidate.url));
      const target = publicArticleUrl(row?.url);
      if (target && !redirectedToHome(candidate.url, target) && typeof row.html === "string" && !blocked.test(row.html.slice(0, 800))) {
        const parsed = readPage(row.html.slice(0, 600000), target, { url: candidate.url });
        if (parsed.access !== "metadata") page = parsed;
      }
    }
    if (channel && Array.isArray(rows)) {
      const records: Page[] = rows.flatMap(row => {
        const target = publicArticleUrl(row.url); if (!target || telegramPostKey(target)?.split("/")[0] !== channel) return [];
        const post = telegramRecord(row, { url: target });
        if (!post?.published) return [];
        const minskDay = new Date(Date.parse(post.published) + 3 * 3600_000).toISOString().slice(0, 10);
        if ((from && minskDay < from) || (through && minskDay > through)) return [];
        return !context || matchesEvent(post.title, post.excerpt, context.topic, context.variants) ? [post] : [];
      });
      records.sort((a, b) => (a.published || "").localeCompare(b.published || ""));
      const selected = records.slice(0, Math.max(0, 20 - Object.keys(session.pages).length));
      for (const post of selected) session.pages[urlKey(post.url)] = { ...post, accessProof: { method: "apify", url: post.url, runId: attempt.runId, checkedAt: new Date().toISOString() } };
      page = { ...metadataPage(candidate), listing: true, links: selected.map(post => ({ url: post.url, label: post.title, evidence: post.excerpt, publishedHint: post.published || undefined, kind: "related" })) };
      if (rows.length >= 20) attempt.reason = "channel_result_capped";
      else if (records.length > selected.length) attempt.reason = "source_page_budget";
    }
    const result = page ? { ...page, accessProof: { method: isTelegram ? "apify" as const : "apify-web" as const, url: candidate.url, runId: attempt.runId, checkedAt: new Date().toISOString() } } : null;
    if (result) session.pages[urlKey(candidate.url)] = result;
    attempt.status = page && (!channel || page.links.length > 0) ? "read" : "failed"; attempt.reason = page && (!channel || page.links.length > 0) ? attempt.reason : "no_exact_accessible_source"; await save();
    return result;
  } catch (error) {
    attempt.reason = error instanceof Error && /^apify_\w+$/.test(error.message) ? error.message : "poll_unavailable";
    // Keep a known run pollable; never start it again after a transport timeout.
    await save(); return null;
  }
}

function rpcJSON(raw: string): Record<string, any> | null {
  try { return JSON.parse(raw); } catch { /* MCP may use SSE packets. */ }
  for (const packet of raw.split(/\r?\n\r?\n/)) {
    const text = packet.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("\n");
    try { const obj = JSON.parse(text); if (obj.result || obj.error) return obj; } catch { /* Not a JSON result. */ }
  }
  return null;
}
export async function brightHtml(url: string, deadline: number): Promise<{ html: string; url: string } | null> {
  const key = Deno.env.get("EVENT_BRIGHT_DATA_API_KEY") || Deno.env.get("BRIGHT_DATA_API_KEY");
  const endpoint = new URL("https://mcp.brightdata.com/mcp"); endpoint.searchParams.set("token", key || ""); endpoint.searchParams.set("tools", "web_fetch");
  const headers: Record<string, string> = { Accept: "application/json, text/event-stream", "Content-Type": "application/json" }; let id = 0;
  async function rpc(method: string, params: unknown, notification = false) {
    const r = await fetch(endpoint, { method: "POST", redirect: "error", headers, signal: signal(deadline, 45000),
      body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(notification ? {} : { id: ++id }) }) });
    if (!r.ok) { await r.body?.cancel(); throw Error("bright_http_" + r.status); }
    const sid = r.headers.get("mcp-session-id"); if (sid) headers["Mcp-Session-Id"] = sid;
    return rpcJSON(await boundedText(r));
  }
  const init = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "monitor-event", version: "3" } });
  const protocol = init?.result?.protocolVersion; if (typeof protocol !== "string") throw Error("bright_protocol");
  headers["Mcp-Protocol-Version"] = protocol; await rpc("notifications/initialized", {}, true);
  const result = (await rpc("tools/call", { name: "web_fetch", arguments: { url, format: "html" } }))?.result;
  if (!result || result.isError) throw Error("bright_read_unavailable");
  const data = result.structuredContent || result.content?.filter((p: { type: string }) => p.type === "text")
    .map((p: { text: string }) => rpcJSON(p.text) || rpcJSON(p.text.slice(p.text.indexOf("{"), p.text.lastIndexOf("}") + 1))).find(Boolean);
  const value = data?.data || data;
  if (value?.format !== "html" || typeof value.content !== "string" || value.content.length < 50 || blocked.test(value.content.slice(0, 800))) return null;
  const finalUrl = publicArticleUrl(value.final_url || value.url || url);
  return finalUrl && !redirectedToHome(url, finalUrl) ? { html: value.content.slice(0, 200000), url: finalUrl } : null;
}

export function archiveSnapshot(raw: unknown, original: string): { url: string; capturedAt: string } | null {
  try {
  const row = (raw as { archived_snapshots?: { closest?: Record<string, unknown> } })?.archived_snapshots?.closest;
  if (!row?.available || row.status !== "200" || typeof row.timestamp !== "string" || !/^\d{14}$/.test(row.timestamp) || typeof row.url !== "string") return null;
  const parsed = new URL(row.url); const match = parsed.pathname.match(/^\/web\/(\d{14})(?:id_)?\/(https?:\/\/.+)$/);
  if (parsed.hostname !== "web.archive.org" || !match || match[1] !== row.timestamp || !publicArticleUrl(match[2]) || urlKey(match[2]) !== urlKey(original)) return null;
  const t = row.timestamp; const capturedAt = publicationDate(`${t.slice(0,4)}-${t.slice(4,6)}-${t.slice(6,8)}T${t.slice(8,10)}:${t.slice(10,12)}:${t.slice(12,14)}Z`);
  return capturedAt && capturedAt.replace(/\D/g, "").slice(0, 14) === t ? { url: `https://web.archive.org/web/${t}id_/${original}`, capturedAt } : null;
  } catch { return null; }
}
async function archived(candidate: Candidate, deadline: number, through: string | null): Promise<Page | null> {
  const endpoint = new URL("https://archive.org/wayback/available"); endpoint.searchParams.set("url", candidate.url);
  if (through) endpoint.searchParams.set("timestamp", through.replaceAll("-", "") + "235959");
  const r = await fetch(endpoint, { redirect: "error", signal: signal(deadline, 6500) });
  if (!r.ok) { await r.body?.cancel(); return null; }
  const snapshot = archiveSnapshot(JSON.parse(await boundedText(r)), candidate.url); if (!snapshot) return null;
  const progress: Progress = { phase: "dns" };
  const reply = await downloadHtml(new URL(snapshot.url), signal(deadline, 6500), progress);
  if (!reply || reply.status !== 200 || blocked.test(reply.html.slice(0, 800))) return null;
  const page = telegramPostKey(candidate.url) ? readTelegramPost(reply.html, candidate.url, { url: candidate.url })
    : readPage(reply.html, candidate.url, { url: candidate.url });
  return page && page.access !== "metadata" ? { ...page, url: candidate.url,
    accessProof: { method: "archive", url: snapshot.url, capturedAt: snapshot.capturedAt, checkedAt: new Date().toISOString() } } : null;
}

export async function reserveRead(candidate: Candidate, original: Page, deadline: number, session: TraceSession, save: () => Promise<void>, through: string | null, from: string | null = null, context?: { topic: string; variants: string[]; cited?: boolean }): Promise<Page> {
  if (original.paywalled || original.issue === "unsupported" || (original.listing && !(from && context?.topic && telegramChannelKey(candidate.url))) || original.access === "readable" || deadline - Date.now() < 3000) return original;
  if (original.access === "lead" && (original.text?.length || 0) >= 20 && !original.issue) return original;
  if (!publicArticleUrl(candidate.url)) return original;
  const config = accessConfigured(); const attempts = session.diagnostics.access;
  const telegram = Boolean(telegramPostKey(candidate.url) || telegramChannelKey(candidate.url));
  const actorDenied = attempts.some(a => a.actor === (telegram ? telegramActor : webActor) && /^apify_http_(?:401|402|403|429)$/.test(a.reason || ""));
  if ((telegram ? config.telegram : config.web) && !actorDenied && ![404, 410].includes(original.transport?.status || 0)) {
    const page = await apifyReserve(candidate, deadline, session, save, through, from, context); if (page) return page;
    if (attempts.some(a => a.url === candidate.url && a.status === "pending")) return original;
  } else if (!telegramChannelKey(candidate.url) && config.brightRead && ![404, 410].includes(original.transport?.status || 0) && attempts.filter(a => a.route === "bright").length < 2 &&
      !attempts.some(a => a.route === "bright" && urlKey(a.url) === urlKey(candidate.url))) {
    const attempt: AccessAttempt = { url: candidate.url, route: "bright", status: "starting" }; attempts.push(attempt); await save();
    try {
      const raw = await once(session, "bright-read:" + urlKey(candidate.url), save, () => brightHtml(candidate.url, deadline));
      const page = raw ? readPage(raw.html, raw.url, { url: candidate.url }) : null;
      attempt.status = page && page.access !== "metadata" ? "read" : "failed";
      if (page && page.access !== "metadata") {
        const result = { ...page, accessProof: { method: "bright" as const, url: candidate.url, checkedAt: new Date().toISOString() } };
        session.pages[urlKey(candidate.url)] = result; await save(); return result;
      }
      await save();
    } catch (error) { attempt.status = error instanceof Error && /^bright_(?:http_|read_|protocol)/.test(error.message) ? "failed" : "uncertain";
      attempt.reason = "read_unavailable"; await save(); }
  }
  if (telegramChannelKey(candidate.url)) return original;
  // Keep one of the three lookups for an explicit source that may arrive on continuation.
  const archiveLimit = context?.cited === false ? 2 : 3;
  if (attempts.filter(a => a.route === "archive").length < archiveLimit && !attempts.some(a => a.route === "archive" && urlKey(a.url) === urlKey(candidate.url)) && deadline - Date.now() > 4000) {
    const attempt: AccessAttempt = { url: candidate.url, route: "archive", status: "starting" }; attempts.push(attempt); await save();
    try {
      const page = await once(session, "archive:" + urlKey(candidate.url), save, () => archived(candidate, deadline, through));
      attempt.status = page ? "read" : "absent"; if (page) session.pages[urlKey(candidate.url)] = page; await save(); if (page) return page;
    } catch { attempt.status = "failed"; attempt.reason = "archive_unavailable"; await save(); }
  }
  return original;
}
