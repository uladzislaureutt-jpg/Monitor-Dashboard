// Conservative server-side full-text retrieval for an admin-selected original URL.
// No cookies, paywall bypass, private networks or redirects to private addresses.
import type { Deps } from "./core.ts";

const MAX_BYTES = 2_500_000;
const ALLOWED_PORTS = new Set(["", "80", "443"]);
const BLOCKED_NAMES = /^(localhost|metadata\.google\.internal|metadata\.canonical\.internal|.*\.internal|.*\.local|.*\.localhost|.*\.home\.arpa)$/i;

function ipv4(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return null;
  const nums = parts.map(Number);
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
}
export function isPublicAddress(raw: string): boolean {
  let value = raw.trim().toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  if (value.includes(":")) {
    if (value.includes("%")) return false;
    let expanded = value;
    const tailV4 = expanded.match(/(\d+\.\d+\.\d+\.\d+)$/)?.[1];
    if (tailV4) {
      const v = ipv4(tailV4); if (!v) return false;
      expanded = expanded.slice(0, -tailV4.length) + ((v[0] << 8) | v[1]).toString(16) + ":" + ((v[2] << 8) | v[3]).toString(16);
    }
    const halves = expanded.split("::"); if (halves.length > 2) return false;
    const left = halves[0] ? halves[0].split(":") : []; const right = halves[1] ? halves[1].split(":") : [];
    if (halves.length === 1 && left.length !== 8) return false;
    if (left.length + right.length > 8) return false;
    const groups = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
    if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return false;
    const h = groups.map((g) => parseInt(g, 16));
    if (h.every((g) => g === 0)) return false; // ::
    if (h.slice(0, 7).every((g) => g === 0) && h[7] === 1) return false; // ::1
    if (h.slice(0, 5).every((g) => g === 0) && (h[5] === 0xffff || h[5] === 0)) return false; // mapped/compatible
    if ((h[0] & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
    if ((h[0] & 0xffc0) === 0xfe80) return false; // link local
    if ((h[0] & 0xffc0) === 0xfec0) return false; // site local (deprecated)
    if ((h[0] & 0xff00) === 0xff00) return false; // multicast
    if (h[0] === 0x0064 && h[1] === 0xff9b) return false; // NAT64
    if (h[0] === 0x2002 || h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0db8 || h[1] === 0x0010)) return false; // 6to4, Teredo, docs, ORCHID
    if (h[0] === 0x0100 && h.slice(1, 4).every((g) => g === 0)) return false; // discard-only
    return true;
  }
  const p = ipv4(value);
  if (!p) return !value.includes(":");
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51) return false;
  if (a === 203 && b === 0) return false;
  return true;
}
export async function publicUrl(raw: string, deps: Deps): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("invalid_url"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !ALLOWED_PORTS.has(url.port)) throw new Error("url_not_allowed");
  if (url.hostname.startsWith("[") || url.hostname.includes(":")) throw new Error("ipv6_not_allowed");
  if (url.hostname.replace(/\.$/, "").split(".").some((part) => !/^[a-z0-9-]+$/i.test(part))) throw new Error("url_not_allowed");
  const host = url.hostname.replace(/\.$/, "");
  if (BLOCKED_NAMES.test(host) || ipv4(host) && !isPublicAddress(host)) throw new Error("private_address");
  if (deps.resolveDns) {
    let addresses: string[] = [];
    try { addresses = await deps.resolveDns(host); } catch { throw new Error("dns_error"); }
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a))) throw new Error("private_address");
  } else if (!ipv4(host)) {
    // Without DNS verification (only in unit tests) a domain literal is not fetched.
    if (!/^[a-z0-9.-]+$/i.test(host)) throw new Error("url_not_allowed");
  }
  return url;
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", laquo: "«", raquo: "»", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" };
export function decodeEntities(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[\w]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return entities[code.toLowerCase()] ?? whole;
  });
}
function cleanBlock(html: string) {
  const text = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/blockquote)>/gi, "$&");
  return text;
}
function toText(fragment: string) {
  const withBreaks = cleanBlock(fragment)
    .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6]|blockquote|section)>/gi, "\n")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ");
  return decodeEntities(withBreaks).replace(/\r/g, "").split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter((line) => line.length > 0 && !/^(читать далее|читать полностью|подписывайтесь|реклама|поделиться|перейти к содержанию)$/i.test(line))
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
export function extractArticle(html: string) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|canvas|template|nav|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const titleMatch = clean.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i) || clean.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? toText(titleMatch[1]).slice(0, 300) : "";
  const articleBlocks = [...clean.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map((m) => toText(m[1])).filter(Boolean);
  const main = clean.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const paragraphs = (source: string) => [...source.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => toText(m[1])).filter((s) => s.length >= 25);
  let selected = articleBlocks.sort((a, b) => b.length - a.length)[0] || (main ? toText(main[1]) : "");
  let semanticContainer = Boolean(articleBlocks.length || main);
  if (!selected) {
    const body = clean.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] || clean;
    const list = paragraphs(body);
    selected = list.length >= 2 ? list.join("\n\n") : toText(body);
  }
  selected = selected.replace(/\n{3,}/g, "\n\n").trim();
  if (title && selected.startsWith(title + "\n")) selected = selected.slice(title.length + 1).trim();
  return { title, text: selected, paragraphs: selected ? selected.split(/\n+/).filter(Boolean).length : 0, semanticContainer };
}

function bytesLimited(response: Response, deps: Deps): Promise<Uint8Array> {
  if (!response.body) return Promise.resolve(new Uint8Array());
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let total = 0;
  return (async () => {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      if (!value) continue; total += value.byteLength;
      if (total > MAX_BYTES) { await reader.cancel(); throw new Error("response_too_large"); }
      chunks.push(value);
    }
    const out = new Uint8Array(total); let offset = 0; for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
    return out;
  })();
}

export async function fetchPublicArticle(rawUrl: string, deps: Deps) {
  let current: URL;
  try { current = await publicUrl(rawUrl, deps); } catch (error) { return { ok: false as const, error: "url_rejected", reason: (error as Error).message }; }
  let response: Response | null = null;
  for (let hop = 0; hop <= 3; hop += 1) {
    try {
      response = await deps.fetch(current.toString(), { method: "GET", redirect: "manual", signal: AbortSignal.timeout(20000), headers: { "User-Agent": "BankBB-Monitor/0.9.74 (+editorial full-text)", Accept: "text/html,application/xhtml+xml" } });
    } catch (error) { return { ok: false as const, error: "fetch_failed", reason: error instanceof Error ? error.name : "network_error" }; }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location"); if (!location || hop === 3) return { ok: false as const, error: "too_many_redirects" };
      try { current = await publicUrl(new URL(location, current).toString(), deps); } catch (error) { return { ok: false as const, error: "url_rejected", reason: (error as Error).message }; }
      continue;
    }
    break;
  }
  if (!response) return { ok: false as const, error: "fetch_failed" };
  if (!response.ok) return { ok: false as const, error: "source_http_error", status: response.status };
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) return { ok: false as const, error: "unsupported_content_type" };
  let bytes: Uint8Array;
  try { bytes = await bytesLimited(response, deps); } catch (error) { return { ok: false as const, error: (error as Error).message }; }
  let charset = contentType.match(/charset=([^;\s]+)/i)?.[1]?.replace(/["']/g, "") || "";
  if (!charset) {
    const ascii = new TextDecoder("latin1").decode(bytes.slice(0, 4096));
    charset = ascii.match(/<meta[^>]+charset=["']?\s*([\w-]+)/i)?.[1] || "utf-8";
  }
  let html: string;
  try { html = new TextDecoder(charset).decode(bytes); } catch { html = new TextDecoder("utf-8").decode(bytes); }
  const extracted = extractArticle(html);
  if (extracted.text.length < 250) return { ok: false as const, error: "text_not_extracted" };
  const isFull = extracted.semanticContainer && extracted.paragraphs >= 2 && extracted.text.length >= 400;
  const hashBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(extracted.text));
  const textHash = Array.from(new Uint8Array(hashBuffer), (b) => b.toString(16).padStart(2, "0")).join("");
  return {
    ok: true as const, text: extracted.text, title: extracted.title, text_status: isFull ? "full" : "partial",
    text_source: extracted.semanticContainer ? "server_html_semantic_container" : "server_html_fallback",
    text_length: extracted.text.length, text_hash: textHash, retrieved_at: new Date(deps.now()).toISOString(), paragraphs: extracted.paragraphs,
    reason: isFull ? "semantic_article_container" : "completeness_not_proven",
  };
}
