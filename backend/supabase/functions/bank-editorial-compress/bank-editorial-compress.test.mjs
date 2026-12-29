import test from "node:test";
import assert from "node:assert/strict";
import { handleBankEditorialCompress } from "./core.ts";
import { isPublicAddress, fetchPublicArticle, extractArticle } from "./fulltext.ts";

const uid = "a".repeat(36);
const room = "https://kcmmnngcjfmyjzzczvko.supabase.co";
const source = [
  "Национальный банк Беларуси сохранил ключевую ставку на уровне 9,5 процента годовых. Регулятор отметил замедление инфляции до 5,8 процента в декабре.",
  "Средняя ставка по новым рублёвым вкладам выросла до 12,4 процента. Банки увеличили доходность по краткосрочным депозитам населения.",
  "Объём кредитования юридических лиц увеличился на 7,3 процента с начала года. Основной спрос пришёлся на финансирование оборотного капитала предприятий.",
  "Белорусский рубль укрепился к доллару в ходе торгов на Белорусской валютно-фондовой бирже. Поддержку курсу оказали высокие процентные ставки и сезонное предложение валюты.",
  "Международный валютный фонд улучшил прогноз роста экономики Беларуси на следующий год. Эксперты ожидают увеличения ВВП на 2,1 процента при сохранении макроэкономической стабильности.",
  "Население активнее покупало иностранную валюту через обменные пункты банков. Чистая покупка валюты физическими лицами составила 214 миллионов долларов за месяц.",
  "Правительство обсудило меры поддержки экспортёров и доступность льготного кредитования. Отдельное внимание уделено расчётам с партнёрами из стран Евразийского экономического союза.",
  "Крупнейшие банки сообщили о росте чистой прибыли по итогам одиннадцати месяцев. Улучшение результата связано с увеличением процентных доходов и снижением отчислений в резервы.",
  "Банк развития предложил расширить финансирование инвестиционных проектов в промышленности. Программа предусматривает долгосрочные ресурсы для модернизации производственных линий.",
  "Аналитики предупреждают о сохранении внешних рисков для финансового сектора. Они рекомендуют учитывать волатильность сырьевых рынков и возможное ужесточение денежно-кредитной политики.",
].join("\n\n");
// Exact extractive subset: six whole sentences, same order, no rewritten wording.
const compressed = source.split("\n\n").slice(0, 7).join("\n\n");

function json(body, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }
function makeDb() { return { attempts: [], calls: [] }; }
function dbFetch(db) {
  return async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method || "GET";
    if (url.origin === room) {
      if (url.pathname === "/auth/v1/user") return json({ id: uid });
      if (url.pathname === "/rest/v1/monitor_profiles") return json([{ id: uid, status: "active", is_admin: true, password_change_required: false }]);
      return json({}, 404);
    }
    if (url.pathname.endsWith("/rest/v1/bank_editorial_ai_attempts")) {
      if (method === "POST") { const row = JSON.parse(String(init.body)); db.attempts.push(row); return new Response(null, { status: 201 }); }
      let rows = [...db.attempts];
      const id = url.searchParams.get("id"); if (id?.startsWith("eq.")) rows = rows.filter((x) => x.id === id.slice(3));
      const user = url.searchParams.get("user_id"); if (user?.startsWith("eq.")) rows = rows.filter((x) => x.user_id === user.slice(3));
      const doc = url.searchParams.get("document_uid"); if (doc?.startsWith("eq.")) rows = rows.filter((x) => x.document_uid === doc.slice(3));
      const applied = url.searchParams.get("applied_at");
      if (applied === "not.is.null") rows = rows.filter((x) => x.applied_at);
      if (applied === "is.null") rows = rows.filter((x) => !x.applied_at);
      return json(rows);
    }
    if (url.pathname.endsWith("/rest/v1/bank_editorial_ai_attempts") && method === "PATCH") return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/rest/v1/bank_editorial_ai_attempts") && method === "PATCH") return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/rest/v1/bank_editorial_ai_attempts") && method === "PATCH") return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/rest/v1/bank_editorial_ai_attempts") && method === "PATCH") return new Response(null, { status: 204 });
    // PATCH is handled below after URL parsing; the repeated guard keeps the mock explicit.
    return json({ error: "unexpected_route" }, 500);
  };
}
function installPatch(db) {
  return async (input, init = {}) => {
    const url = new URL(String(input)); const method = init.method || "GET";
    if (url.pathname.endsWith("/rest/v1/bank_editorial_ai_attempts") && method === "PATCH") {
      const wantedId = (url.searchParams.get("id") || "").replace(/^eq\./, "");
      const row = db.attempts.find((x) => String(x.id) === wantedId);
      if (!row) return json({}, 404);
      if (url.searchParams.get("applied_at") === "is.null" && row.applied_at) return json({}, 409);
      Object.assign(row, JSON.parse(String(init.body || "{}"))); return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/rest/v1/bank_editorial_ai_calls") && method === "POST") { db.calls.push(JSON.parse(String(init.body))); return new Response(null, { status: 201 }); }
    return null;
  };
}
function makeDeps(db, providers, extraEnv = {}) {
  const env = { SUPABASE_URL: "https://second.supabase.test", SUPABASE_SERVICE_ROLE_KEY: "service-fixture", GROQ_API_KEY: "groq-fixture", ...extraEnv };
  const now = () => 1798015000000;
  const fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.startsWith("https://second.supabase.test")) {
      const patched = await (installPatch(db))(input, init); if (patched) return patched;
    }
    const fromDb = await dbFetch(db)(input, init); if (fromDb && fromDb.status !== 404 && fromDb.status !== 500) return fromDb;
    const providerName = url.includes("api.groq.com") ? "groq" : url.includes("api.cloudflare.com") ? "cloudflare" : "";
    if (providerName) { if (!providers[providerName]) throw new Error("unexpected provider"); return providers[providerName](JSON.parse(String(init.body)), init); }
    if (fromDb) return fromDb;
    throw new Error("unexpected fetch " + url);
  };
  return { env: (name) => env[name], now, fetch };
}
function groqOk(text, tokens = { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 }) {
  return () => json({ choices: [{ message: { content: JSON.stringify({ compressed_text: text }) } }], usage: tokens });
}
function request(body, headers = { Authorization: "Bearer user-token", "x-monitor-key": "fixture" }) { return new Request("https://second.supabase.test/functions/v1/bank-editorial-compress", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }); }
async function confirm(db, deps, result) { return handleBankEditorialCompress(request({ action: "confirm", document_uid: "bank:r1:item1", attempt_id: result.attempt_id, result_sha256: result.result_sha256 }), deps); }

test("accounting migration helper mock keeps PATCH routing unambiguous", async () => {
  const db = makeDb(); const deps = makeDeps(db, {});
  // The mock's PATCH override must run before the generic attempt query.
  const r = await deps.fetch("https://second.supabase.test/rest/v1/bank_editorial_ai_attempts?id=eq.none", { method: "PATCH", body: "{}" });
  assert.equal(r.status, 404);
});

test("authentication, usage and isolation from the first project", async () => {
  const db = makeDb(); let providerCalls = 0; const deps = makeDeps(db, { groq: () => { providerCalls += 1; return json({}, 500); } });
  assert.equal((await handleBankEditorialCompress(new Request("https://x", { method: "OPTIONS" }), deps)).status, 204);
  assert.equal((await handleBankEditorialCompress(request({ action: "usage", document_uid: "bank:r:1" }, {}), deps)).status, 403);
  const usage = await handleBankEditorialCompress(request({ action: "usage", document_uid: "bank:r:1" }), deps);
  assert.equal(usage.status, 200); assert.deepEqual(await usage.json(), { applied_count: 0, limit: 2 });
  assert.equal(providerCalls, 0);
});

test("Groq success is validated, applied by hash and only then counted", async () => {
  const db = makeDb(); const deps = makeDeps(db, { groq: groqOk(compressed) });
  const r = await handleBankEditorialCompress(request({ action: "compress", document_uid: "bank:r1:item1", text: source, mode: "standard", title: "Ставка", source: "БелТА" }), deps);
  if (r.status !== 200) console.log("DEBUG2", await r.clone().text(), JSON.stringify(db.attempts));
  assert.equal(r.status, 200); const data = await r.json();
  assert.equal(data.provider, "groq"); assert.equal(data.mechanism, "groq"); assert.equal(data.fallback_used, false); assert.equal(data.attempts, 1);
  assert.equal(data.usage.total_tokens, 180); assert.ok(data.reduction_pct >= 18 && data.reduction_pct <= 42);
  assert.match(data.attempt_id, /^[a-f0-9-]{36}$/); assert.match(data.result_sha256, /^[a-f0-9]{64}$/);
  assert.equal(db.attempts.length, 1); assert.equal(db.attempts[0].status, "success"); assert.equal(db.attempts[0].applied_at, undefined);
  assert.equal(db.calls.length, 1); assert.equal(db.calls[0].status, "ok"); assert.equal(db.calls[0].total_tokens, 180);
  const u1 = await (await handleBankEditorialCompress(request({ action: "usage", document_uid: "bank:r1:item1" }), deps)).json();
  assert.equal(u1.applied_count, 0, "unapplied result must not consume the user limit");
  const bad = await handleBankEditorialCompress(request({ action: "confirm", document_uid: "bank:r1:item1", attempt_id: data.attempt_id, result_sha256: "0".repeat(64) }), deps);
  assert.equal(bad.status, 409);
  const confirmed = await confirm(db, deps, data); assert.equal(confirmed.status, 200); assert.equal((await confirmed.json()).applied_count, 1);
  const u2 = await (await handleBankEditorialCompress(request({ action: "usage", document_uid: "bank:r1:item1" }), deps)).json();
  assert.equal(u2.applied_count, 1);
  const again = await confirm(db, deps, data); assert.equal(again.status, 200); assert.equal((await again.json()).applied_count, 1, "confirmation is idempotent");
});

test("rejected, identical and failed AI results never consume the user limit and every call is counted", async () => {
  for (const [label, provider, expectedStatus] of [
    ["identical", groqOk(source), 422],
    ["provider failure", () => json({ error: { message: "rate limited" } }, 429), 502],
  ]) {
    const db = makeDb(); const deps = makeDeps(db, { groq: provider });
    const r = await handleBankEditorialCompress(request({ action: "compress", document_uid: "bank:r1:item1", text: source, mode: "standard", title: "t", source: "s" }), deps);
    assert.equal(r.status, expectedStatus, label);
    assert.equal(db.attempts[0].applied_at, undefined, label);
    assert.equal(db.attempts[0].status === "success", false, label);
    assert.ok(db.calls.length >= 1, label);
    const usage = await (await handleBankEditorialCompress(request({ action: "usage", document_uid: "bank:r1:item1" }), deps)).json();
    assert.equal(usage.applied_count, 0, label);
    if (label === "identical") { assert.equal(db.calls.length, 2); assert.equal(db.attempts[0].request_count, 2); assert.equal(db.attempts[0].usage.total_tokens, 360); }
  }
});

test("Cloudflare is the sequential fallback only after Groq 429 and is reported honestly", async () => {
  const db = makeDb(); let order = [];
  const deps = makeDeps(db, {
    groq: () => { order.push("groq"); return json({ error: { message: "rate limited" } }, 429); },
    cloudflare: () => { order.push("cloudflare"); return json({ result: { response: JSON.stringify({ compressed_text: compressed }), usage: { prompt_tokens: 90, completion_tokens: 70, total_tokens: 160 } } }); },
  }, { CLOUDFLARE_ACCOUNT_ID: "account-fixture", CLOUDFLARE_API_TOKEN: "token-fixture" });
  const r = await handleBankEditorialCompress(request({ action: "compress", document_uid: "bank:r1:item1", text: source, mode: "standard" }), deps);
  assert.equal(r.status, 200); const data = await r.json();
  assert.deepEqual(order, ["groq", "cloudflare"]); assert.equal(data.provider, "cloudflare"); assert.equal(data.mechanism, "cloudflare");
  assert.equal(data.fallback_used, true); assert.equal(data.requests, 2); assert.equal(data.usage.total_tokens, 160);
  assert.deepEqual(db.calls.map((x) => x.provider), ["groq", "cloudflare"]); assert.deepEqual(db.calls.map((x) => x.fallback), [false, true]);
  assert.equal(db.calls[0].usage ?? db.calls[0].total_tokens, 0); assert.equal(db.attempts[0].provider, "cloudflare"); assert.equal(db.attempts[0].fallback_used, true);
});

test("401 is not hidden by fallback and the two-success limit blocks a third application", async () => {
  const db = makeDb(); const bad = makeDeps(db, { groq: () => json({ error: { message: "bad key" } }, 401) }, { CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "b" });
  const denied = await handleBankEditorialCompress(request({ action: "compress", document_uid: "bank:r1:item1", text: source, mode: "standard" }), bad);
  assert.equal(denied.status, 502); assert.equal((await denied.json()).error, "provider_auth"); assert.equal(db.calls.length, 1);
  const good = makeDeps(db, { groq: groqOk(compressed) });
  let last;
  for (let i = 0; i < 2; i += 1) {
    const r = await handleBankEditorialCompress(request({ action: "compress", document_uid: "bank:r1:item1", text: source, mode: "standard" }), good);
    assert.equal(r.status, 200); last = await r.json(); assert.equal((await confirm(db, good, last)).status, 200);
  }
  const callsBefore = db.calls.length;
  const third = await handleBankEditorialCompress(request({ action: "compress", document_uid: "bank:r1:item1", text: source, mode: "standard" }), good);
  assert.equal(third.status, 429); assert.equal((await third.json()).error, "ai_limit_reached"); assert.equal(db.calls.length, callsBefore, "no paid call for operator limit");
});

test("SSRF protection rejects localhost, private ranges, IPv6 local and bad redirects", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.4.2", "192.168.1.1", "169.254.169.254", "100.64.1.1", "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1"]) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"]) assert.equal(isPublicAddress(ip), true, ip);
  let called = 0; const deps = { env: () => undefined, now: () => 0, fetch: async () => { called += 1; return new Response("x"); }, resolveDns: async () => ["127.0.0.1"] };
  for (const u of ["http://127.0.0.1/", "http://169.254.169.254/", "http://[::1]/", "file:///etc/passwd", "https://evil.test/redirect"]) {
    const r = await fetchPublicArticle(u, deps); assert.equal(r.ok, false, u);
  }
  assert.equal(called, 0, "private targets must be rejected before outbound fetch");
});

test("full-text extraction keeps paragraphs and returns validated metadata", async () => {
  const paras = Array.from({ length: 4 }, (_, i) => `<p>Это содержательный абзац номер ${i + 1} о работе банков и ставках. Он содержит достаточно слов для проверки извлечения основного текста публикации.</p>`).join("");
  const html = `<html><head><title>Заголовок</title></head><body><nav>Меню</nav><article><h1>Заголовок</h1>${paras}</article></body></html>`;
  const e = extractArticle(html); assert.equal(e.paragraphs, 4); assert.match(e.text, /\n/); assert.doesNotMatch(e.text, /Меню/);
  const deps = { env: () => undefined, now: () => 1798015000000, resolveDns: async () => ["93.184.216.34"], fetch: async () => new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }) };
  const r = await fetchPublicArticle("https://example.com/news/1", deps);
  assert.equal(r.ok, true); assert.equal(r.text_status, "full"); assert.equal(r.paragraphs, 4); assert.match(r.text_hash, /^[a-f0-9]{64}$/);
});

const compressedJson = JSON.stringify({ compressed_text: compressed });
const outputText = (text) => ({ type: "output_text", text });
const assistantMessage = (...parts) => ({ type: "message", role: "assistant", status: "completed", content: parts });
const completedOutput = (...items) => ({ object: "response", status: "completed", output: items, usage: { input_tokens: 12, output_tokens: 7 } });
// Real entry point and parser; all three outbound dependencies (auth, DB and AI)
// are local fixtures. No provider token, remote request or archive is required.
async function isolatedCloudflareResult(envelope) {
  const db = makeDb(); const order = [];
  const deps = makeDeps(db, {
    groq: () => { order.push("groq-fixture"); return json({}, 429); },
    cloudflare: () => { order.push("cloudflare-fixture"); return json(envelope); },
  }, { CLOUDFLARE_ACCOUNT_ID: "account-fixture", CLOUDFLARE_API_TOKEN: "token-fixture" });
  const response = await handleBankEditorialCompress(request({ action: "compress", document_uid: "bank:fixture:cloudflare", text: source, mode: "standard" }), deps);
  return { db, order, response, data: await response.json() };
}

for (const [name, envelope] of [
  ["wrapped Responses, split text with ignored reasoning and tool output", { result: completedOutput(
    { type: "reasoning", content: [outputText("never part of the answer")] },
    { type: "function_call", arguments: compressedJson },
    { type: "message", role: "user", content: [outputText("not the assistant")] },
    assistantMessage(outputText(compressedJson.slice(0, 50)), outputText(compressedJson.slice(50))),
  ) }],
  ["top-level Responses", completedOutput(assistantMessage(outputText(compressedJson)))],
  ["legacy Chat Completions", { result: { choices: [{ message: { content: compressedJson } }] } }],
  ["legacy structured response", { result: { response: { compressed_text: compressed } } }],
]) {
  test("isolated Cloudflare adapter reads " + name, async () => {
    const { response, data, db, order } = await isolatedCloudflareResult(envelope);
    assert.equal(response.status, 200); assert.equal(data.provider, "cloudflare");
    assert.equal(data.compressed_text.replace(/\s+/g, " ").trim(), compressed.replace(/\s+/g, " ").trim()); assert.equal(data.fallback_used, true);
    if ((envelope.result ?? envelope).output) assert.equal(data.usage.total_tokens, 19);
    assert.deepEqual(order, ["groq-fixture", "cloudflare-fixture"]);
    assert.equal(db.attempts[0].applied_at, undefined);
  });
}

for (const [name, envelope, why] of [
  ["reasoning and tools only", completedOutput({ type: "reasoning", content: [outputText(compressedJson)] }, { type: "function_call", arguments: compressedJson }), "empty_provider_response"],
  ["incomplete response", { ...completedOutput(assistantMessage(outputText(compressedJson))), status: "incomplete" }, "empty_provider_response"],
  ["incomplete message", completedOutput({ ...assistantMessage(outputText(compressedJson)), status: "in_progress" }), "empty_provider_response"],
  ["refusal with misleading text", completedOutput(assistantMessage(outputText(compressedJson), { type: "refusal", refusal: "no" })), "empty_provider_response"],
  ["invalid JSON", completedOutput(assistantMessage(outputText("not JSON"))), "invalid_json_content"],
  ["JSON missing expected field", completedOutput(assistantMessage(outputText('{"summary":"not compressed_text"}'))), "missing_compressed_text"],
]) {
  test("isolated Cloudflare adapter rejects " + name, async () => {
    const { response, db, order } = await isolatedCloudflareResult({ result: envelope });
    assert.equal(response.status, 502); assert.equal(db.calls.at(-1).error_code, why);
    assert.deepEqual(order, ["groq-fixture", "cloudflare-fixture"]);
    assert.notEqual(db.attempts[0].status, "success"); assert.equal(db.attempts[0].applied_at, undefined);
  });
}
