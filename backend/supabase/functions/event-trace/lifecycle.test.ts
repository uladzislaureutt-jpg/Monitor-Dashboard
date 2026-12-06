import { resumeDecision, staleRun, publicJson } from "./lifecycle.ts";
import { createSession } from "./recovery.ts";
function equal(a: unknown, b: unknown) { if (JSON.stringify(a) !== JSON.stringify(b)) throw Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
Deno.test("resume requests are idempotent even if their first response was lost", () => {
  const run = { status: "partial", options: { lastResumeKey: "same" }, result: { continuation: { available: true }, _session: createSession("input") } };
  equal(resumeDecision(run, "same"), "read"); equal(resumeDecision(run, "new"), "claim");
  equal(resumeDecision({ ...run, status: "running" }, "new"), "read");
  equal(resumeDecision({ ...run, options: { cleared: true } }, "new"), "unavailable");
});
Deno.test("a completed run and a spent investigation cannot be restarted through resume", () => {
  const state = createSession("input"); state.pass = 3;
  const run = { status: "partial", result: { continuation: { available: true }, _session: state } };
  equal(resumeDecision(run, "new"), "unavailable");
  state.diagnostics.access.push({ url: "https://t.me/channel/42", route: "apify", status: "pending", runId: "ExistingRunId12345" });
  equal(resumeDecision(run, "new"), "claim");
  equal(resumeDecision({ ...run, status: "complete" }, "new"), "unavailable");
});
Deno.test("a continued run is expired from its last checkpoint, and its journal stays server-side", () => {
  const now = Date.parse("2026-12-06T12:00:00Z");
  equal(staleRun("2026-12-06T11:59:00Z", now), false); equal(staleRun("2026-12-06T11:57:00Z", now), true);
  equal(JSON.parse(publicJson({ run: { result: { _session: { private: true }, continuation: { available: true } } } })), { run: { result: { continuation: { available: true } } } });
});
