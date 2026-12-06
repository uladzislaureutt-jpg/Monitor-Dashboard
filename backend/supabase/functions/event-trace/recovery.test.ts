import { createSession, once } from "./recovery.ts";
function equal(a: unknown, b: unknown) { if (JSON.stringify(a) !== JSON.stringify(b)) throw Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
Deno.test("the durable journal records intent before a billable call and reuses the result", async () => {
  const state = createSession("input"); let durable = ""; let calls = 0;
  const save = async () => { durable = JSON.stringify(state); };
  equal(await once(state, "paid", save, async () => { equal(JSON.parse(durable).operations.paid.status, "started"); calls++; return ["answer"]; }), ["answer"]);
  const next = createSession("input", JSON.parse(durable));
  equal(await once(next, "paid", async () => {}, async () => { calls++; return []; }), ["answer"]);
  equal([calls, next.pass], [1, 2]);
});
Deno.test("a journal entry left in flight cannot be replayed after worker loss", async () => {
  const state = createSession("input"); state.operations.paid = { status: "started" }; let calls = 0;
  const error = await once(state, "paid", async () => {}, async () => { calls++; }).catch(e => e.message);
  equal([calls, error], [0, "request_outcome_unknown"]);
});
Deno.test("checkpoint failure prevents dispatch and continuation never resets a budget", async () => {
  const state = createSession("input"); let calls = 0;
  await once(state, "paid", async () => { throw Error("database down"); }, async () => { calls++; }).catch(() => {});
  equal(calls, 0);
  createSession("input", state); createSession("input", state);
  let error = ""; try { createSession("input", state); } catch (e) { error = (e as Error).message; }
  equal([state.pass, error], [3, "resume_unavailable"]);
  error = ""; try { createSession("different input", { ...state, pass: 1 }); } catch (e) { error = (e as Error).message; }
  equal(error, "resume_unavailable");
});

Deno.test("known external jobs remain pollable after three passes without resetting the search budget", () => {
  const state = createSession("input"); state.pass = 3;
  state.diagnostics.access.push({ route: "apify", url: "https://t.me/channel/42", status: "pending", runId: "ExistingRunId12345" });
  state.diagnostics.newsCredits = 40;
  const next = createSession("input", state);
  equal([next.pass, next.diagnostics.newsCredits, next.diagnostics.access.length], [3, 40, 1]);
});
