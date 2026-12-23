import { getVersion } from "@tauri-apps/api/app";
import { ensureWorkroomSession, loadWorkroomConfig, loadWorkroomSession } from "./workroom";
import { compressionRange, compressionReduction, effectiveCompressionMode, type CompressionMode } from "./editorialCompression";

/** Bank editorial work is isolated in the second Supabase project. */
export const BANK_FUNCTION_URL = "https://caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-editorial-compress";
export const MAX_BANK_AI_APPLICATIONS = 2;

export class BankAiError extends Error {
  code: string; status: number; appliedCount?: number; limit?: number;
  constructor(code: string, status: number, info: Record<string, unknown> = {}) {
    super(code); this.name = "BankAiError"; this.code = code; this.status = status;
    if (typeof info.applied_count === "number") this.appliedCount = info.applied_count;
    if (typeof info.limit === "number") this.limit = info.limit;
  }
}

export type BankAiResult = {
  compressedText: string; reductionPct: number; model: string; provider: "groq" | "cloudflare"; mechanism: string;
  mode: CompressionMode; effectiveMode: Exclude<CompressionMode, "auto">; attempts: number;
  fallbackUsed: boolean; usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  attemptId: string; resultSha256: string; appliedCount: number; limit: number;
  requests: number; latencyMs: number | null;
};

async function bankRequest(body: Record<string, unknown>, timeoutMs = 50000) {
  const config = loadWorkroomConfig();
  const current = loadWorkroomSession();
  if (!current) throw new BankAiError("AI_AUTH_REQUIRED", 401);
  const session = await ensureWorkroomSession(config, current);
  const response = await fetch(BANK_FUNCTION_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      "x-monitor-key": config.anonKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await response.text();
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(raw) as Record<string, unknown>; } catch { /* handled below */ }
  if (!response.ok) {
    const code = String(payload.error || `HTTP_${response.status}`);
    throw new BankAiError(code, response.status, payload);
  }
  return payload;
}

export async function bankAiUsage(documentUid: string) {
  const payload = await bankRequest({ action: "usage", document_uid: documentUid }, 15000);
  return { appliedCount: Math.max(0, Number(payload.applied_count || 0)), limit: Number(payload.limit || MAX_BANK_AI_APPLICATIONS) };
}

export async function bankAiCompress(input: { text: string; mode: CompressionMode; title: string; source: string; documentUid: string }): Promise<BankAiResult> {
  const appVersion = await getVersion().catch(() => "0.0.0");
  const payload = await bankRequest({
    action: "compress", document_uid: input.documentUid, text: input.text, mode: input.mode,
    title: input.title, source: input.source, app_version: appVersion,
  });
  const compressedText = typeof payload.compressed_text === "string" ? payload.compressed_text.trim() : "";
  if (!compressedText) throw new BankAiError("AI_CLIENT_INVALID_RESULT", 200, payload);
  const effectiveMode = (["light", "standard", "maximum", "extract"].includes(String(payload.effective_mode))
    ? payload.effective_mode : effectiveCompressionMode(input.text, input.mode)) as Exclude<CompressionMode, "auto">;
  const reductionPct = compressionReduction(input.text, compressedText);
  const range = compressionRange(effectiveMode);
  if (reductionPct <= 0 || reductionPct < range.min || reductionPct > range.max) {
    throw new BankAiError(`AI_CLIENT_REJECTED_RANGE:${reductionPct}:${range.min}-${range.max}`, 200, payload);
  }
  const usage = (payload.usage || {}) as Record<string, unknown>;
  return {
    compressedText, reductionPct, effectiveMode, mode: input.mode,
    model: String(payload.model || "openai/gpt-oss-120b"),
    provider: payload.provider === "cloudflare" ? "cloudflare" : "groq",
    mechanism: String(payload.mechanism || payload.provider || "groq"),
    attempts: Math.max(1, Number(payload.attempts || payload.request_count || 1)),
    requests: Math.max(1, Number(payload.request_count || payload.attempts || 1)),
    fallbackUsed: payload.fallback_used === true,
    usage: { promptTokens: Number(usage.prompt_tokens || 0), completionTokens: Number(usage.completion_tokens || 0), totalTokens: Number(usage.total_tokens || 0) },
    attemptId: String(payload.attempt_id || ""), resultSha256: String(payload.result_sha256 || ""),
    appliedCount: Number(payload.applied_count || 0), limit: Number(payload.limit || MAX_BANK_AI_APPLICATIONS), latencyMs: null,
  };
}

/** Call only after the validated, changed text has actually been written to the editor workspace. */
export async function confirmBankAiApplication(input: { documentUid: string; attemptId: string; resultSha256: string }) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const payload = await bankRequest({ action: "confirm", document_uid: input.documentUid, attempt_id: input.attemptId, result_sha256: input.resultSha256 }, 15000);
      return { appliedCount: Number(payload.applied_count || 0), limit: Number(payload.limit || MAX_BANK_AI_APPLICATIONS), already: payload.already === true };
    } catch (error) { lastError = error; if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1))); }
  }
  throw lastError;
}

export async function fetchBankFullText(url: string) {
  const payload = await bankRequest({ action: "fetch_text", url }, 45000);
  if (typeof payload.text !== "string" || !payload.text.trim()) throw new BankAiError("TEXT_NOT_EXTRACTED", 200, payload);
  return {
    text: payload.text as string,
    title: typeof payload.title === "string" ? payload.title : "",
    textStatus: payload.text_status === "full" ? "full" as const : "partial" as const,
    textSource: String(payload.text_source || "server_html"),
    textHash: typeof payload.text_hash === "string" ? payload.text_hash : null,
    retrievedAt: typeof payload.retrieved_at === "string" ? payload.retrieved_at : new Date().toISOString(),
    textLength: Number(payload.text_length || payload.text.length),
    reason: typeof payload.reason === "string" ? payload.reason : null,
  };
}

/** Persist an operator-requested full-text upgrade in the existing private draft.
 * The server rejects shortening and non-article/unknown items and archives the old payload. */
export async function persistBankFullText(input: { runId: string; itemId: string; text: string; textStatus: "full" | "partial"; textSource: string; textLength: number; textHash: string; retrievedAt: string }) {
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(input.runId) || !/^[a-f0-9]{64}$/.test(input.itemId)) throw new BankAiError("TEXT_PERSIST_UNAVAILABLE", 422);
  const config = loadWorkroomConfig(); const current = loadWorkroomSession();
  if (!current) throw new BankAiError("AI_AUTH_REQUIRED", 401);
  const session = await ensureWorkroomSession(config, current);
  const response = await fetch(`https://caskauzffgfjxiwiexhf.supabase.co/functions/v1/bank-drafts?run=${encodeURIComponent(input.runId)}&text=1`, {
    method: "PATCH", headers: { Authorization: `Bearer ${session.accessToken}`, "x-monitor-key": config.anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({ schema: "bank.draft.itemtext.v1", item_id: input.itemId, full_text: input.text, text_status: input.textStatus,
      text_source: input.textSource, text_length: input.textLength, text_hash: input.textHash, retrieved_at: input.retrievedAt }),
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(25000),
  });
  const raw = await response.text(); let payload: Record<string, unknown> = {}; try { payload = JSON.parse(raw); } catch { /* error below */ }
  if (!response.ok) throw new BankAiError(String(payload.error || `HTTP_${response.status}`), response.status, payload);
  return { updated: payload.updated === true, previousLength: Number(payload.previous_length || 0) };
}
