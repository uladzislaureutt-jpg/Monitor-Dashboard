import type { Candidate, Page } from "./core.ts";

import type { Diagnostics } from "./contracts.ts";
export type { AccessProof, AccessAttempt, QueryLog, Diagnostics } from "./contracts.ts";
type Operation = { status: "started" | "done" | "failed"; value?: unknown; error?: string };
export type TraceSession = {
  version: 1; pass: number; fingerprint: string; operations: Record<string, Operation>; pages: Record<string, Page>;
  diagnostics: Diagnostics; candidates: Candidate[]; accepted?: string[];
};
export function pendingSources(session: TraceSession) { return session.diagnostics.access.filter(a => a.status === "pending" || a.status === "starting").length; }

export function createSession(fingerprint: string, prior?: TraceSession): TraceSession {
  if (prior && (prior.version !== 1 || prior.fingerprint !== fingerprint || (prior.pass >= 3 && !pendingSources(prior)))) throw Error("resume_unavailable");
  if (prior) {
    prior.pass = Math.min(3, prior.pass + 1); prior.diagnostics.pass = prior.pass;
    return prior;
  }
  return { version: 1, pass: 1, fingerprint, operations: {}, pages: {}, candidates: [], diagnostics: {
    queries: [], access: [], rejected: [], languages: [], newsCredits: 0,
    limits: { pages: 20, tavily: 5, newscatcher: 8, apify: 3, brightRead: 2 }, pass: 1,
  } };
}

// Persist the intent before any billable operation. A worker lost after dispatch must not replay it.
export async function once<T>(session: TraceSession, key: string, save: () => Promise<void>, work: () => Promise<T>): Promise<T> {
  const old = session.operations[key];
  if (old?.status === "done") return old.value as T;
  if (old) throw new Error(old.error || "request_outcome_unknown");
  session.operations[key] = { status: "started" };
  await save();
  try {
    const value = await work();
    session.operations[key] = { status: "done", value };
    await save();
    return value;
  } catch (error) {
    const code = error instanceof Error && /^[a-z_]+(?:_\d{3})?$/.test(error.message) ? error.message : "request_failed";
    session.operations[key] = { status: "failed", error: code };
    await save();
    throw new Error(code);
  }
}

export function queryKey(provider: string, query: string, from: string | null, through: string | null, page = 0, domains?: string[]) {
  return JSON.stringify([provider, query, from, through, page, domains || []]);
}

export function safeFailure(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  return /^(?:tavily|newscatcher|bright|apify)_[a-z_]+(?:_\d{3})?$/.test(code) ? code : "request_failed";
}

