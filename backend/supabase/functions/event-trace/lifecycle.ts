import { pendingSources, type TraceSession } from "./recovery.ts";

type StoredRun = { status: string; options?: { cleared?: boolean; lastResumeKey?: string }; result?: {
  continuation?: { available: boolean }; _session?: TraceSession;
} | null };
export function resumeDecision(run: StoredRun | null, requestId: string): "read" | "claim" | "unavailable" {
  if (!run || run.options?.cleared) return "unavailable";
  if (run.status === "running" || run.options?.lastResumeKey === requestId) return "read";
  const state = run.result?._session;
  return ["partial", "failed"].includes(run.status) && run.result?.continuation?.available && state?.version === 1 &&
    (state.pass < 3 || pendingSources(state) > 0) ? "claim" : "unavailable";
}
export function staleRun(updatedAt: string, now = Date.now()) { return now - Date.parse(updatedAt) > 115_000; }
export function publicJson(value: unknown) { return JSON.stringify(value, (key, item) => key === "_session" ? undefined : item); }
