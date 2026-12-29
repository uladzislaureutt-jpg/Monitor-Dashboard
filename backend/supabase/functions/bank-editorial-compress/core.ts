// Bank-BB editorial compression service. Runs only in the second Supabase project.
// All authorization checks use the existing first-project workroom identities;
// no text, drafts or queues are written to the first project.

import { fetchPublicArticle } from "./fulltext.ts";

export type Deps = { fetch: typeof fetch; env: (name: string) => string | undefined; now: () => number; resolveDns?: (host: string) => Promise<string[]> };
type Mode = "auto" | "light" | "standard" | "maximum" | "extract";
type EffectiveMode = Exclude<Mode, "auto">;
type Provider = "groq" | "cloudflare";
type Usage = { prompt_tokens: number; completion_tokens: number; total_tokens: number };
type ProviderResult = { ok: boolean; content?: string; status: number; errorCode?: string; usage: Usage; latencyMs: number };

const ROOM = "https://kcmmnngcjfmyjzzczvko.supabase.co";
const GROQ_MODEL = "openai/gpt-oss-120b";
const CF_MODEL = "@cf/openai/gpt-oss-120b";
const MAX_TEXT = 40000;
const MAX_AI_APPLICATIONS = 2;
const MAX_TECH_REQUESTS_PER_HOUR = 20;
const MAX_TECH_ATTEMPTS_PER_DOCUMENT_DAY = 8;
const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-monitor-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
const norm = (value: string) => value.replace(/\s+/g, " ").trim();
const emptyUsage = (): Usage => ({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
const addUsage = (a: Usage, b: Usage): Usage => ({ prompt_tokens: a.prompt_tokens + b.prompt_tokens, completion_tokens: a.completion_tokens + b.completion_tokens, total_tokens: a.total_tokens + b.total_tokens });
const tokenNumber = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0; };

function hex(buffer: ArrayBuffer) { return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join(""); }
async function sha256(value: string) { return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))); }
function uuid() { return crypto.randomUUID(); }

function sourceSentences(value: string) {
  return (norm(value).match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g) ?? []).map(norm).filter((part) => part.length >= 8);
}
function sentenceCount(value: string) { return sourceSentences(value).length; }
function effectiveMode(mode: Mode, text: string): EffectiveMode {
  if (mode !== "auto") return mode;
  return sentenceCount(text) <= 6 || norm(text).length < 900 ? "light" : "standard";
}
function ratioRange(mode: EffectiveMode) {
  if (mode === "light") return { minRatio: 0.86, maxRatio: 0.97, targetRatio: 0.92, label: "5–12%" };
  if (mode === "maximum") return { minRatio: 0.40, maxRatio: 0.60, targetRatio: 0.50, label: "40–60%" };
  if (mode === "extract") return { minRatio: 0.20, maxRatio: 0.40, targetRatio: 0.30, label: "60–80%" };
  return { minRatio: 0.58, maxRatio: 0.82, targetRatio: 0.70, label: "20–40%" };
}
function numericTokens(value: string) {
  return new Set((value.match(/\b\d[\d\s.,:%–—\-/]*\d\b|\b\d+\b/g) ?? []).map(norm));
}
function quotedSpans(value: string) {
  const result: string[] = [];
  for (const match of value.matchAll(/[«“\"]([^»”\"]{8,})[»”\"]/g)) result.push(norm(match[1] || ""));
  return result;
}
function suspiciousNames(value: string) {
  const result = new Set<string>();
  const re = /\b([А-ЯЁІЎA-Z][а-яёіўa-z'’\-]{2,}\s+[А-ЯЁІЎA-Z][а-яёіўa-z'’\-]{2,}(?:\s+[А-ЯЁІЎA-Z][а-яёіўa-z'’\-]{2,})?)\b/g;
  for (const match of value.matchAll(re)) result.add(norm(match[1] || ""));
  return result;
}
function wordSet(value: string) { return new Set((value.toLocaleLowerCase("ru-RU").match(/[a-zа-яёіў0-9'’\-]{3,}/g) ?? [])); }
function sentenceGrounded(original: string, compressed: string) {
  const source = sourceSentences(original).map(wordSet);
  for (const sentence of sourceSentences(compressed)) {
    const words = wordSet(sentence);
    if (words.size < 3) continue;
    let best = 0;
    for (const candidate of source) {
      let common = 0;
      for (const word of words) if (candidate.has(word)) common += 1;
      best = Math.max(best, common / words.size);
    }
    if (best < 0.45) return false;
  }
  return true;
}
/** Remove only horizontal noise; keep the model's paragraph boundaries. */
function cleanResult(value: string) {
  return value.replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
export function validateCompression(original: string, compressed: string, mode: EffectiveMode) {
  const source = norm(original);
  const result = cleanResult(compressed).replace(/\[\s*(?:…|\.{3})\s*\]/g, " ").replace(/\n/g, " ").replace(/\s{2,}/g, " ").trim();
  if (!result) return { ok: false, reason: "empty_result", result, ratio: 0 };
  const ratio = result.length / Math.max(1, source.length);
  const range = ratioRange(mode);
  if (ratio < range.minRatio) return { ok: false, reason: "over_compressed", result, ratio };
  if (ratio > range.maxRatio) return { ok: false, reason: "under_compressed", result, ratio };
  const sourceNumbers = numericTokens(source);
  for (const token of numericTokens(result)) if (!sourceNumbers.has(token)) return { ok: false, reason: `new_number:${token}`, result, ratio };
  const sourceFolded = source.toLocaleLowerCase("ru-RU");
  for (const quote of quotedSpans(result)) if (!sourceFolded.includes(quote.toLocaleLowerCase("ru-RU"))) return { ok: false, reason: "changed_quote", result, ratio };
  for (const name of suspiciousNames(result)) if (!sourceFolded.includes(name.toLocaleLowerCase("ru-RU"))) return { ok: false, reason: `new_name:${name}`, result, ratio };
  if (!sentenceGrounded(source, result)) return { ok: false, reason: "sentence_not_grounded", result, ratio };
  return { ok: true, reason: "ok", result, ratio };
}

function instructions(mode: EffectiveMode, retryReason = "") {
  const range = ratioRange(mode);
  const targetPercent = Math.round((1 - range.targetRatio) * 100);
  const hardTarget = mode === "light"
    ? `Сократи текст примерно на ${range.label}. Итог должен быть заметно короче исходника, но не ниже 86% его длины.`
    : mode === "extract"
      ? `Подготовь экстракт: сократи текст примерно на ${range.label}; целевой ориентир — около ${targetPercent}%. Итог должен занимать строго 20–40% длины исходника. Оставь только ядро сюжета: что произошло, кого и где касается, существенные даты, числа, суммы, имена и официальную реакцию.`
      : mode === "maximum"
        ? `Сократи текст примерно на ${range.label}; целевой ориентир — около ${targetPercent}%. Итог должен занимать 40–60% длины исходника.`
        : `Сократи текст примерно на ${range.label}; целевой ориентир — около ${targetPercent}%. Итог должен занимать примерно 60–80% длины исходника.`;
  const retry = retryReason ? `\nПРЕДЫДУЩАЯ ПОПЫТКА НЕ ПРОШЛА ПРОВЕРКУ (${retryReason}). На этот раз строго соблюдай целевой объём.` : "";
  return `Ты редактор банковского информационного обзора. Нужно аккуратно сократить исходную публикацию, не превращая её в пересказ. ${hardTarget}${retry}\n\nЖЁСТКИЕ ПРАВИЛА:\n1. Не добавляй ни одного факта, вывода, причины, оценки или связки, которых нет в исходнике.\n2. Сохраняй смысл, место, действующих лиц, даты, числа, суммы, масштабы, названия организаций и официальную реакцию.\n3. Удаляй прежде всего служебную редакционную упаковку, подписи к фото, призывы подписаться, сведения о каналах/ботах, повторы, исторический фон и второстепенные детали.\n4. Допускается лёгкое грамматическое уплотнение длинной фразы, но без изменения фактов и тональности.\n5. Не используй маркеры пропуска […], [...], многоточие как обозначение вырезанного текста и служебные комментарии.\n6. Не добавляй заголовок, источник, URL или пояснения. Нужен только готовый текст публикации для редактора.\n7. Прямые цитаты либо сохраняй дословно, либо удаляй целиком; не переписывай слова внутри цитаты.\n8. Язык исходника сохраняй. Русский и белорусский текст обрабатывай одинаково аккуратно.\n9. Сохраняй важные абзацы исходника; не сливай весь результат в один абзац.\n10. Объём — обязательное требование, а не рекомендация.\n\nВерни строго JSON-объект с единственным полем compressed_text.`;
}
function groqPayload(text: string, mode: EffectiveMode, userContext: string, retryReason = "") {
  return {
    model: GROQ_MODEL, reasoning_effort: "low", reasoning_format: "hidden", temperature: 0.2, max_tokens: 7000,
    messages: [{ role: "system", content: instructions(mode, retryReason) }, { role: "user", content: `${userContext}${userContext ? "\n\n" : ""}ИСХОДНЫЙ ТЕКСТ:\n${text}` }],
    response_format: { type: "json_schema", json_schema: { name: "editorial_compression", strict: true, schema: { type: "object", properties: { compressed_text: { type: "string" } }, required: ["compressed_text"], additionalProperties: false } } },
  };
}

// Workers AI may return legacy response/choices or a Responses API envelope.
// Read only completed assistant output text. Never walk arbitrary JSON: tool
// calls and reasoning can contain plausible JSON that is not the final answer.
function cloudflareContent(answer: any): unknown {
  if (!Array.isArray(answer?.output)) return answer?.response ?? answer?.choices?.[0]?.message?.content;
  if (answer.status != null && answer.status !== "completed") return undefined;
  const chunks: string[] = [];
  for (const item of answer.output) {
    if (item?.type !== "message" || item.role !== "assistant") continue;
    if ((item.status != null && item.status !== "completed") || !Array.isArray(item.content)) return undefined;
    for (const part of item.content) {
      if (part?.type === "refusal") return undefined;
      if (part?.type === "output_text" && typeof part.text === "string") chunks.push(part.text);
    }
  }
  return chunks.join("");
}

async function callProvider(provider: Provider, deps: Deps, text: string, mode: EffectiveMode, userContext: string, retryReason: string): Promise<ProviderResult> {
  const started = deps.now();
  let url = ""; let headers: Record<string, string> = { "Content-Type": "application/json" }; let payload: Record<string, unknown>;
  if (provider === "groq") {
    const key = deps.env("GROQ_API_KEY") || "";
    url = "https://api.groq.com/openai/v1/chat/completions";
    headers = { ...headers, Authorization: `Bearer ${key}` };
    payload = groqPayload(text, mode, userContext, retryReason);
  } else {
    const account = deps.env("CLOUDFLARE_ACCOUNT_ID") || "";
    const token = deps.env("CLOUDFLARE_API_TOKEN") || "";
    url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/${CF_MODEL}`;
    headers = { ...headers, Authorization: `Bearer ${token}` };
    payload = { ...groqPayload(text, mode, userContext, retryReason), model: undefined, reasoning_format: undefined, response_format: { type: "json_object" }, max_tokens: 7000 };
    delete payload.model; delete payload.reasoning_format;
  }
  let response: Response;
  try {
    response = await deps.fetch(url, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(35000) });
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    return { ok: false, status: 0, errorCode: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network_error", usage: emptyUsage(), latencyMs: Math.max(0, deps.now() - started) };
  }
  let raw = "";
  try { raw = await response.text(); } catch { /* reported as invalid response below */ }
  const latencyMs = Math.max(0, deps.now() - started);
  if (!response.ok) return { ok: false, status: response.status, errorCode: `http_${response.status}`, usage: emptyUsage(), latencyMs };
  let decoded: any;
  try { decoded = JSON.parse(raw); } catch { return { ok: false, status: response.status, errorCode: "invalid_provider_json", usage: emptyUsage(), latencyMs }; }
  const answer = provider === "cloudflare" ? (decoded?.result || decoded) : decoded;
  let content = provider === "cloudflare" ? cloudflareContent(answer) : decoded?.choices?.[0]?.message?.content;
  if (content && typeof content === "object") content = JSON.stringify(content);
  if (typeof content !== "string" || !content.trim()) return { ok: false, status: response.status, errorCode: "empty_provider_response", usage: emptyUsage(), latencyMs };
  const usageRaw = answer?.usage || decoded?.usage || {};
  const usage = { prompt_tokens: tokenNumber(usageRaw.prompt_tokens ?? usageRaw.input_tokens), completion_tokens: tokenNumber(usageRaw.completion_tokens ?? usageRaw.output_tokens), total_tokens: tokenNumber(usageRaw.total_tokens ?? ((usageRaw.prompt_tokens ?? usageRaw.input_tokens ?? 0) + (usageRaw.completion_tokens ?? usageRaw.output_tokens ?? 0))) };
  let textOut = "";
  try { const parsed = JSON.parse(content); textOut = typeof parsed?.compressed_text === "string" ? parsed.compressed_text : ""; } catch { return { ok: false, status: response.status, errorCode: "invalid_json_content", usage, latencyMs }; }
  if (!textOut.trim()) return { ok: false, status: response.status, errorCode: "missing_compressed_text", usage, latencyMs };
  return { ok: true, content: textOut, status: response.status, usage, latencyMs };
}

function serviceHeaders(deps: Deps) {
  const key = deps.env("SUPABASE_SERVICE_ROLE_KEY") || "";
  return { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}
async function database(deps: Deps, path: string, init: RequestInit = {}) {
  const base = deps.env("SUPABASE_URL") || "";
  if (!base || !serviceHeaders(deps).apikey) return { ok: false, status: 503, rows: null as any };
  try {
    const r = await deps.fetch(`${base}/rest/v1/${path}`, { ...init, headers: { ...serviceHeaders(deps), ...(init.headers || {}) } });
    const raw = await r.text(); let rows: any = null;
    try { rows = raw ? JSON.parse(raw) : null; } catch { rows = null; }
    return { ok: r.ok, status: r.status, rows };
  } catch { return { ok: false, status: 503, rows: null as any }; }
}

/** Verify the existing workroom admin identity in project one. No project-one writes. */
async function authorize(req: Request, deps: Deps): Promise<{ uid: string } | null> {
  const auth = req.headers.get("authorization") || "";
  const key = req.headers.get("x-monitor-key") || "";
  if (!/^Bearer [\w.-]+$/.test(auth) || !key) return null;
  const opts = { headers: { Authorization: auth, apikey: key }, redirect: "error" as RequestRedirect };
  const user = await deps.fetch(ROOM + "/auth/v1/user", opts).catch(() => null);
  if (!user?.ok) return null;
  const uid = String((await user.json().catch(() => ({})))?.id || "");
  if (!/^[a-f0-9-]{36}$/i.test(uid)) return null;
  const r = await deps.fetch(ROOM + "/rest/v1/monitor_profiles?select=id,status,is_admin,password_change_required&id=eq." + uid, opts).catch(() => null);
  if (!r?.ok) return null;
  const [profile] = await r.json().catch(() => []) as any[];
  return profile?.id === uid && profile?.is_admin === true && profile?.status === "active" && profile?.password_change_required === false ? { uid } : null;
}

const validDocumentUid = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9:_-]{1,200}$/.test(v);
const since = (deps: Deps, ms: number) => new Date(deps.now() - ms).toISOString();

async function finish(deps: Deps, id: string, patch: Record<string, unknown>) {
  return database(deps, `bank_editorial_ai_attempts?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ ...patch, updated_at: new Date(deps.now()).toISOString() }) });
}
async function recordCall(deps: Deps, row: Record<string, unknown>) {
  return database(deps, "bank_editorial_ai_calls", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify(row) });
}

export async function handleBankEditorialCompress(req: Request, deps: Deps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const user = await authorize(req, deps);
  if (!user) return json({ error: "access" }, 403);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_request" }, 400);
  const action = body.action === "confirm" || body.action === "usage" || body.action === "fetch_text" ? body.action : "compress";
  if (action === "fetch_text") {
    const url = typeof body.url === "string" ? body.url.trim().slice(0, 4096) : "";
    if (!url) return json({ error: "invalid_url" }, 422);
    const result = await fetchPublicArticle(url, deps);
    return json(result, result.ok ? 200 : result.error === "source_http_error" ? 424 : 422);
  }
  if (!validDocumentUid(body.document_uid)) return json({ error: "invalid_document_uid" }, 422);
  const documentUid: string = body.document_uid;

  const appliedQuery = await database(deps, `bank_editorial_ai_attempts?select=id&user_id=eq.${user.uid}&document_uid=eq.${encodeURIComponent(documentUid)}&applied_at=not.is.null&limit=20`);
  if (!appliedQuery.ok || !Array.isArray(appliedQuery.rows)) return json({ error: "accounting_unavailable" }, 503);
  const applied = appliedQuery.rows.length;
  if (action === "usage") return json({ applied_count: applied, limit: MAX_AI_APPLICATIONS });
  if (action === "confirm") {
    const id = String(body.attempt_id || "");
    const suppliedHash = String(body.result_sha256 || "");
    if (!/^[a-f0-9-]{36}$/i.test(id) || !/^[a-f0-9]{64}$/i.test(suppliedHash)) return json({ error: "invalid_confirmation" }, 422);
    const found = await database(deps, `bank_editorial_ai_attempts?select=id,status,result_sha256,applied_at,document_uid&id=eq.${encodeURIComponent(id)}&user_id=eq.${user.uid}&limit=1`);
    const row = Array.isArray(found.rows) ? found.rows[0] : null;
    if (!row || row.document_uid !== documentUid) return json({ error: "attempt_not_found" }, 404);
    if (row.applied_at) return json({ confirmed: true, already: true, applied_count: applied, limit: MAX_AI_APPLICATIONS });
    if (row.status !== "success" || row.result_sha256 !== suppliedHash) return json({ error: "attempt_not_confirmable" }, 409);
    const patch = await database(deps, `bank_editorial_ai_attempts?id=eq.${encodeURIComponent(id)}&user_id=eq.${user.uid}&applied_at=is.null`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ applied_at: new Date(deps.now()).toISOString(), applied_text_sha256: suppliedHash, updated_at: new Date(deps.now()).toISOString() }) });
    if (!patch.ok) return json({ error: "confirmation_failed" }, 503);
    return json({ confirmed: true, already: false, applied_count: applied + 1, limit: MAX_AI_APPLICATIONS });
  }

  if (applied >= MAX_AI_APPLICATIONS) return json({ error: "ai_limit_reached", applied_count: applied, limit: MAX_AI_APPLICATIONS }, 429);
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text.length < 120) return json({ error: "text_too_short" }, 400);
  if (text.length > MAX_TEXT) return json({ error: "text_too_long", max_chars: MAX_TEXT }, 400);
  const mode: Mode = ["light", "standard", "maximum", "extract"].includes(body.mode) ? body.mode : "auto";
  const effective = effectiveMode(mode, text);
  const title = typeof body.title === "string" ? body.title.slice(0, 500) : "";
  const source = typeof body.source === "string" ? body.source.slice(0, 300) : "";
  const userContext = [source ? `Источник: ${source}` : "", title ? `Заголовок: ${title}` : ""].filter(Boolean).join("\n");
  const groqKey = deps.env("GROQ_API_KEY") || "";
  if (!groqKey) return json({ error: "groq_not_configured" }, 503);
  const cfConfigured = Boolean(deps.env("CLOUDFLARE_ACCOUNT_ID") && deps.env("CLOUDFLARE_API_TOKEN"));

  const recent = await database(deps, `bank_editorial_ai_attempts?select=id,created_at,document_uid,status&user_id=eq.${user.uid}&created_at=gte.${encodeURIComponent(since(deps, 3600_000))}&limit=500`);
  if (!recent.ok || !Array.isArray(recent.rows)) return json({ error: "accounting_unavailable" }, 503);
  if (recent.rows.length >= MAX_TECH_REQUESTS_PER_HOUR) return json({ error: "technical_rate_limit", retry_after_seconds: 3600 }, 429);
  const dayQuery = await database(deps, `bank_editorial_ai_attempts?select=id&user_id=eq.${user.uid}&document_uid=eq.${encodeURIComponent(documentUid)}&created_at=gte.${encodeURIComponent(since(deps, 86400_000))}&limit=100`);
  if (!dayQuery.ok || !Array.isArray(dayQuery.rows)) return json({ error: "accounting_unavailable" }, 503);
  if (dayQuery.rows.length >= MAX_TECH_ATTEMPTS_PER_DOCUMENT_DAY) return json({ error: "technical_document_limit", retry_after_seconds: 86400 }, 429);

  const attemptId = uuid();
  const sourceSha = await sha256(text);
  const started = await database(deps, "bank_editorial_ai_attempts", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ id: attemptId, user_id: user.uid, document_uid: documentUid, requested_mode: mode, effective_mode: effective, status: "started", source_length: text.length, source_sha256: sourceSha, created_at: new Date(deps.now()).toISOString(), updated_at: new Date(deps.now()).toISOString() }) });
  if (!started.ok) return json({ error: "accounting_unavailable" }, 503);

  let provider: Provider = "groq";
  let fallbackUsed = false;
  let requests = 0;
  let usage = emptyUsage();
  let validation: ReturnType<typeof validateCompression> | null = null;
  let lastError = "";
  let retryReason = "";
  let finalText = "";

  while (requests < 2) {
    requests += 1;
    const result = await callProvider(provider, deps, text, effective, userContext, retryReason);
    usage = addUsage(usage, result.usage);
    const logged = await recordCall(deps, {
      attempt_id: attemptId, user_id: user.uid, provider, model: provider === "groq" ? GROQ_MODEL : CF_MODEL,
      requested_mode: mode, effective_mode: effective, fallback: provider === "cloudflare",
      attempt_no: requests, status: result.ok ? "ok" : "provider_error", http_status: result.status || null,
      error_code: result.errorCode || null, prompt_tokens: result.usage.prompt_tokens, completion_tokens: result.usage.completion_tokens,
      total_tokens: result.usage.total_tokens, latency_ms: result.latencyMs, created_at: new Date(deps.now()).toISOString(),
    });
    if (!logged.ok) {
      await finish(deps, attemptId, { status: "error", error_code: "accounting_write_failed", request_count: requests, usage, provider, model: provider === "groq" ? GROQ_MODEL : CF_MODEL, fallback_used: fallbackUsed });
      return json({ error: "accounting_write_failed", attempt_id: attemptId }, 503);
    }
    if (!result.ok) {
      lastError = result.errorCode || "provider_error";
      const transient = result.status === 0 || result.status === 429 || result.status >= 500 || result.errorCode === "invalid_json_content" || result.errorCode === "empty_provider_response" || result.errorCode === "invalid_provider_json";
      if (provider === "groq" && transient && cfConfigured && !fallbackUsed) {
        provider = "cloudflare"; fallbackUsed = true; continue;
      }
      break;
    }
    const checked = validateCompression(text, result.content || "", effective);
    validation = checked;
    if (checked.ok) { finalText = checked.result; break; }
    lastError = `compression_validation_failed:${checked.reason}`;
    retryReason = `${checked.reason}; фактическое сокращение ${Math.max(0, Math.round((1 - checked.ratio) * 1000) / 10)}%`;
    if (requests >= 2) break;
  }

  const basePatch = { provider, model: provider === "groq" ? GROQ_MODEL : CF_MODEL, mechanism: provider, fallback_used: fallbackUsed, request_count: requests, usage, effective_mode: effective };
  if (finalText && validation?.ok) {
    const resultSha = await sha256(finalText);
    const patched = await finish(deps, attemptId, { ...basePatch, status: "success", result_sha256: resultSha, result_length: finalText.length });
    if (!patched.ok) return json({ error: "accounting_write_failed", attempt_id: attemptId }, 503);
    return json({
      ok: true, attempt_id: attemptId, compressed_text: finalText, reduction_pct: Math.max(0, Math.round((1 - validation.ratio) * 1000) / 10),
      model: basePatch.model, provider, mechanism: provider === "groq" ? "groq" : "cloudflare", requested_mode: mode, effective_mode: effective,
      attempts: requests, requests, request_count: requests, fallback_used: fallbackUsed, fallback: fallbackUsed ? "cloudflare" : null,
      usage, result_sha256: resultSha, applied_count: applied, limit: MAX_AI_APPLICATIONS,
    });
  }
  const rejected = lastError.startsWith("compression_validation_failed");
  await finish(deps, attemptId, { ...basePatch, status: rejected ? "rejected" : "error", error_code: lastError.slice(0, 180) });
  if (rejected) return json({ error: "compression_validation_failed", reason: validation?.reason || "validation", retried: requests > 1, effective_mode: effective, attempt_id: attemptId, usage, requests, provider, fallback_used: fallbackUsed }, 422);
  if (lastError === "groq_not_configured") return json({ error: lastError, attempt_id: attemptId }, 503);
  return json({ error: lastError === "http_401" || lastError === "http_403" ? "provider_auth" : "provider_unavailable", provider, detail: lastError, attempt_id: attemptId, usage, requests, fallback_used: fallbackUsed }, 502);
}

export const __test = { effectiveMode, ratioRange, instructions, validateCompression };
