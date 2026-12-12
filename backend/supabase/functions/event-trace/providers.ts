import { candidateUrl, metadataPage, plain, publicArticleUrl, publicSourceUrl, readPage, readTelegramFeed, readTelegramPost, redirectedToHome, telegramChannelKey, telegramFeedKey, telegramPostKey, type Candidate, type Page, type Window } from "./core.ts";

import { downloadHtml, type Progress } from "./transport.ts";
import { platformFeed, publisherFeeds, readPublisherFeed } from "./feeds.ts";

const tavilyEndpoint = "https://api.tavily.com/search";
const brightEndpoint = "https://mcp.brightdata.com/mcp";
const cfModel = "@cf/openai/gpt-oss-120b";

function deadlineSignal(deadline: number, maxMillis: number): AbortSignal {
  return AbortSignal.timeout(Math.max(1, Math.min(maxMillis, deadline - Date.now())));
}

export async function tavily(query: string, window: Window, deadline: number, domains?: string[]): Promise<Candidate[]> {
  const key = Deno.env.get("TAVILY_API_KEY") || Deno.env.get("EVENT_TAVILY_API_KEY");
  if (!key) throw new Error("tavily_not_configured");
  const response = await fetch(tavilyEndpoint, {
    method: "POST", redirect: "error", signal: deadlineSignal(deadline, 8500),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      query, max_results: 7, search_depth: "basic", auto_parameters: false,
      include_answer: false, include_raw_content: false,
      ...(domains?.length ? { include_domains: domains } : {}),
      ...(window.from ? { start_date: window.from } : {}), ...(window.through ? { end_date: nextDay(window.through) } : {}),
    }),
  });
  if (!response.ok) throw new Error(`tavily_http_${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload.results)) throw new Error("tavily_format");
  return payload.results.flatMap((row: Record<string, unknown>) => {
    const url = candidateUrl(row.url);
    return url ? [{ url, title: plain(row.title), excerpt: plain(row.content) }] : [];
  });
}

function readJson(raw: string): Record<string, unknown> | null {
  try { return JSON.parse(raw); } catch { return null; }
}

export function organicResults(raw: unknown): Array<Record<string, unknown>> | null {
  if (Array.isArray(raw)) return !raw.length || raw[0]?.link || raw[0]?.url ? raw : null;
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    return organicResults(obj.organic ?? obj.organic_results ?? obj.results ?? obj.data);
  }
  if (typeof raw !== "string") return null;
  const json = readJson(raw);
  if (json) return organicResults(json);
  // The hosted service places untrusted search JSON between text markers.
  const source = raw.slice(0, 160_000);
  const open = source.indexOf("{");
  const close = source.lastIndexOf("}");
  return open >= 0 && close > open ? organicResults(readJson(source.slice(open, close + 1))) : null;
}

function rpcResult(raw: string): Record<string, unknown> | null {
  const result = readJson(raw);
  if (result) return result;
  for (const packet of raw.split(/\r?\n\r?\n/)) {
    const data = packet.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
    const obj = data.length && readJson(data.join("\n"));
    if (obj && ("result" in obj || "error" in obj)) return obj;
  }
  return null;
}

function nextDay(value: string): string {
  return new Date(Date.parse(value) + 86_400_000).toISOString().slice(0, 10);
}

export async function brightSearch(queries: string[], country: string | null, window: Window, deadline: number,
    onAttempt: () => void): Promise<{ hits: Candidate[]; failures: number }> {
  const key = Deno.env.get("BRIGHT_DATA_API_KEY") || Deno.env.get("EVENT_BRIGHT_DATA_API_KEY");
  if (!key) return { hits: [], failures: 0 };
  const endpoint = new URL(brightEndpoint);
  endpoint.searchParams.set("token", key);
  endpoint.searchParams.set("tools", "search_engine");
  const headers: Record<string, string> = { Accept: "application/json, text/event-stream", "Content-Type": "application/json" };
  let requestId = 0;
  async function rpc(method: string, params: Record<string, unknown>, notification = false) {
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error", headers, signal: deadlineSignal(deadline, 12_000),
      body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(notification ? {} : { id: ++requestId }) }),
    });
    if (!response.ok) throw new Error(`bright_http_${response.status}`);
    const sid = response.headers.get("mcp-session-id");
    if (sid) headers["Mcp-Session-Id"] = sid;
    if (notification) { await response.body?.cancel(); return null; }
    return rpcResult(await response.text());
  }
  const hits: Candidate[] = [];
  let failures = 0;
  try {
    const init = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "monitor-event", version: "1.0" } });
    const protocol = (init?.result as Record<string, unknown> | undefined)?.protocolVersion;
    if (typeof protocol !== "string") return { hits, failures: 1 };
    headers["Mcp-Protocol-Version"] = protocol;
    await rpc("notifications/initialized", {}, true);
    const dates = [window.from && `after:${window.from}`, window.through && `before:${nextDay(window.through)}`].filter(Boolean).join(" ");
    for (const query of queries.slice(0, 2)) {
      if (deadline - Date.now() < 3000) break;
      try {
        // Count a timed-out request as used and never replay it automatically.
        onAttempt();
        const answer = await rpc("tools/call", {
          name: "search_engine",
          arguments: { query: [query, dates].filter(Boolean).join(" "), engine: "google", ...(country ? { country } : {}) },
        });
        const result = answer?.result as { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }>; isError?: boolean } | undefined;
        const rows = result?.isError ? null : organicResults(result?.structuredContent) ??
          result?.content?.filter((part) => part.type === "text").map((part) => organicResults(part.text)).find(Array.isArray);
        if (!rows) {
          failures++;
          if (/quota|unauthori[sz]ed|payment|credit/i.test(JSON.stringify(result || answer).slice(0, 1500))) break;
          continue;
        }
        for (const row of rows.slice(0, 7)) {
          const url = candidateUrl(row.link || row.url);
          if (url) hits.push({ url, title: plain(row.title), excerpt: plain(row.description) });
        }
      } catch (error) {
        failures++;
        if (error instanceof Error && /bright_http_(401|402|403|429)$/.test(error.message)) break;
      }
    }
  } catch { failures++; }
  return { hits, failures };
}


type ParseBudget = { allow: () => boolean; allowReadability: () => boolean; record: (milliseconds: number) => void };

export async function openArticle(candidate: Candidate, deadline: number, budget?: ParseBudget): Promise<Page> {
  const start = Date.now();
  const signal = deadlineSignal(deadline, 6500);
  const progress: Progress = { phase: "dns" };
  const result = (page: Page): Page => ({ ...page, transport: { ...progress, milliseconds: Date.now() - start } });
  if (/\.(?:pdf|png|jpe?g|webp)$/i.test(new URL(candidate.url).pathname)) return result(metadataPage(candidate, "unsupported"));
  const post = telegramPostKey(candidate.url);
  let bestPost: Page | null = null;
  function parse<T>(operation: () => T): T | null {
    if (budget && !budget.allow()) return null;
    const began = performance.now();
    try { return operation(); }
    finally { budget?.record(performance.now() - began); }
  }
  async function download(target: string, kind: "html" | "feed" = "html", requestSignal = signal) {
    let url = publicSourceUrl(target);
    for (let hop = 0; hop < 4 && url && !requestSignal.aborted; hop++) {
      const current = new URL(url);
      if (/\.(?:pdf|png|jpe?g|webp)$/i.test(current.pathname)) return { url, html: "", resource: true };
      const reply = await downloadHtml(current, requestSignal, progress, kind);
      if (!reply) return null;
      if (reply.status >= 300 && reply.status < 400) {
        url = publicSourceUrl(reply.headers.get("location"), url);
        continue;
      }
      return { url, html: reply.html };
    }
    return null;
  }
  try {
    if (post) {
      const [channel, id] = post.split("/");
      for (const target of [`https://t.me/${post}?embed=1`, `https://t.me/s/${channel}?before=${Number(id) + 1}`]) {
        if (signal.aborted) break;
        const page = await download(target);
        if (page?.html) {
          const exact = parse(() => readTelegramPost(page.html, candidate.url, candidate));
          if (exact?.published) return result(exact);
          if (exact) bestPost = exact;
        }
      }
      return result(bestPost || metadataPage(candidate, signal.aborted ? "timeout" : "unavailable"));
    }
    const channel = telegramChannelKey(candidate.url);
    const knownFeed = platformFeed(candidate.url);
    const before = channel && new URL(candidate.url).searchParams.get("before");
    const term = channel && plain(new URL(candidate.url).searchParams.get("q"), 80);
    const suffix = term ? "?q=" + encodeURIComponent(term) : before && /^[1-9]\d{0,10}$/.test(before) ? "?before=" + before : "";
    const channelUrl = channel && ("https://t.me/s/" + channel + suffix);
    const page = await download(channelUrl || candidate.url, "html", knownFeed ? deadlineSignal(deadline, 2800) : signal).catch(() => null);
    if (page && "resource" in page) return result(metadataPage({ ...candidate, url: page.url }, "unsupported"));
    const home = page && redirectedToHome(candidate.url, page.url);
    if (page || knownFeed) {
      const article = home ? metadataPage(candidate, "redirect_home") : page?.html ? parse(() => channel ? readTelegramFeed(page.html, "https://t.me/s/" + channel, candidate)
        : readPage(page.html, page.url, candidate, budget?.allowReadability())) : null;
      if (article && (article.access === "readable" || article.paywalled || article.listing)) return result(article);
      const feeds = knownFeed ? [knownFeed] : page?.html && !home ? parse(() => publisherFeeds(page.html, candidate.url)) ?? [] : [];
      for (const feed of feeds.slice(0, 1)) {
        if (signal.aborted) break;
        try {
          const reply = await download(feed, "feed");
          const entry = reply?.html ? parse(() => readPublisherFeed(reply.html, reply.url, candidate)) : null;
          if (entry && entry.access !== "metadata") return result(entry);
        } catch { /* Retain the original page and explicit incomplete-access status. */ }
      }
      if (article) return result(article);
    }
  } catch { /* Keep the search card and its original URL. */ }
  return result(bestPost || metadataPage(candidate, signal.aborted ? "timeout" : "unavailable"));
}

export function cloudflareConfigured(): boolean {
  return Boolean(Deno.env.get("EVENT_CLOUDFLARE_ACCOUNT_ID") && Deno.env.get("EVENT_CLOUDFLARE_API_TOKEN"));
}

function eventCredentials() {
  const account = Deno.env.get("EVENT_CLOUDFLARE_ACCOUNT_ID");
  const token = Deno.env.get("EVENT_CLOUDFLARE_API_TOKEN");
  if (!account || !token || !/^[0-9a-f]{32}$/i.test(account)) return null;
  // Separate account is a runtime guard as well as a separate secret.
  const reviewAccounts = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID_2", "CLOUDFLARE_SECONDARY_ACCOUNT_ID",
    "CLOUDFLARE_BACKUP_ACCOUNT_ID", "CLOUDFLARE_W_REVIEW_ACCOUNT_ID"].map((key) => Deno.env.get(key)?.toLowerCase());
  return reviewAccounts.includes(account.toLowerCase()) ? null : { account, token };
}

export async function translateQuery(text: string, from: string, to: string, deadline: number) {
  const credentials = eventCredentials();
  if (!credentials) return null;
  const reply = await fetch(`https://api.cloudflare.com/client/v4/accounts/${credentials.account}/ai/run/@cf/meta/m2m100-1.2b`, {
    method: "POST", redirect: "error", signal: deadlineSignal(deadline, 4500),
    headers: { Authorization: "Bearer " + credentials.token, "Content-Type": "application/json" },
    body: JSON.stringify({ text: plain(text, 240), source_lang: from, target_lang: to }),
  });
  if (!reply.ok) { await reply.body?.cancel(); throw Error("translation_unavailable"); }
  const result = (await reply.json()).result;
  return typeof result?.translated_text === "string" ? plain(result.translated_text, 300) || null : null;
}

export async function eventModel(system: string, input: unknown, deadline: number, maxMillis: number, maxTokens: number) {
  const credentials = eventCredentials();
  if (!credentials) return null;
  const { account, token } = credentials;
  try {
    const reply = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${cfModel}`, {
      method: "POST", redirect: "error", signal: deadlineSignal(deadline, maxMillis),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "system", content: system }, { role: "user", content: JSON.stringify(input) }],
        reasoning_effort: "low", temperature: 0.1, max_tokens: maxTokens, response_format: { type: "json_object" },
      }),
    });
    if (!reply.ok) { await reply.body?.cancel(); return null; }
    const data = (await reply.json()).result;
    const text = data?.response || data?.choices?.[0]?.message?.content || data?.output_text ||
      data?.output?.filter((item: { type?: string }) => item.type === "message")
        .flatMap((item: { content?: unknown[] }) => item.content || [])
        .filter((item: { type?: string }) => item.type === "output_text")
        .map((item: { text?: string }) => item.text).join("\n");
    return typeof text === "string" ? readJson(text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, "")) :
      text && typeof text === "object" ? text as Record<string, unknown> : null;
  } catch { return null; }
}
