import { archiveSnapshot, reserveRead, telegramRecord, telegramBuild } from "./access.ts";
import { metadataPage, timeline, urlKey } from "./core.ts";
import { createSession } from "./recovery.ts";
function equal(a: unknown, b: unknown) { if (JSON.stringify(a) !== JSON.stringify(b)) throw Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
function ok(a: unknown) { if (!a) throw Error("Assertion failed"); }
const url = "https://t.me/harbor_news/42";
const record = () => ({ type: "message", url, date: "2026-12-02T12:15:42Z", text: "Harbor warehouse evacuation notice. Original document and full statement.",
  textHtml: 'Harbor warehouse evacuation notice.<br>Original <a href="https://agency.example.org/original">document</a> and full statement.',
  links: ["https://agency.example.org/original"], channelTitle: "Harbor News", isEdited: true });

Deno.test("Telegram reserve verifies the exact post, full text and zoned date while retaining links", () => {
  const page = telegramRecord(record(), { url }); ok(page);
  equal(page!.published, "2026-12-02T12:15:42.000Z");
  equal(page!.links[0].url, "https://agency.example.org/original"); equal(page!.edited, true); equal(page!.updated, null);
  equal(telegramRecord({ ...record(), url: "https://t.me/harbor_news/43" }, { url }), null);
  equal(telegramRecord({ ...record(), date: "2026-12-02T12:15:42" }, { url }), null);
  equal(telegramRecord({ ...record(), text: "Entirely different text to be rejected." }, { url }), null);
});

Deno.test("Telegram forward metadata is distinct from an ordinary outgoing link", () => {
  const page = telegramRecord({ ...record(), isForwarded: true, forwardedFrom: { name: "Harbor Authority", url: "https://t.me/harbor_authority/7" } }, { url });
  equal(page?.links.find(l => l.url.endsWith("/7"))?.kind, "citation");
  ok(page?.links.find(l => l.url.endsWith("/7"))?.evidence?.includes("forwardedFrom.url"));
});

Deno.test("an Apify run is started once and a later pass reads that same run", async () => {
  const oldFetch = globalThis.fetch, oldKey = Deno.env.get("APIFY_API_KEY"); let starts = 0, polls = 0;
  try {
    Deno.env.set("APIFY_API_KEY", "test-key");
    const state = createSession("test"); const saved: string[] = [];
    globalThis.fetch = async (target, options) => {
      const targetUrl = String(target);
      if (targetUrl.includes("/acts/")) {
        starts++; ok(saved.some(s => s.includes('"apify-start:')));
        const query = new URL(targetUrl).searchParams;
        equal([query.get("build"), query.get("maxTotalChargeUsd"), query.get("timeout")], [telegramBuild, "0.01", "45"]);
        equal(JSON.parse(String(options?.body)).channels, [url]);
        return Response.json({ data: { id: "RunIdentifier1234", defaultDatasetId: "DatasetIdentifier1" } });
      }
      if (targetUrl.includes("/actor-runs/")) return Response.json({ data: { status: ++polls === 1 ? "RUNNING" : "SUCCEEDED", usageTotalUsd: 0.0004 } });
      if (targetUrl.includes("/datasets/")) return Response.json([record()]);
      throw Error("Unexpected network access");
    };
    const old = metadataPage({ url }, "unavailable");
    equal((await reserveRead({ url }, old, Date.now() + 20000, state, async () => { saved.push(JSON.stringify(state)); }, null)).access, "metadata");
    const durable = JSON.parse(saved.at(-1)!);
    const page = await reserveRead({ url }, old, Date.now() + 20000, durable, async () => {}, null);
    equal([starts, polls, page.accessProof?.method], [1, 2, "apify"]);
    equal(durable.diagnostics.access[0].costUsd, 0.0004);
    equal(durable.pages[urlKey(url)].access, "readable");
  } finally { globalThis.fetch = oldFetch; if (oldKey === undefined) Deno.env.delete("APIFY_API_KEY"); else Deno.env.set("APIFY_API_KEY", oldKey); }
});

Deno.test("a lost Apify start response is never dispatched again", async () => {
  const oldFetch = globalThis.fetch, oldKey = Deno.env.get("APIFY_API_KEY"); let starts = 0;
  try {
    Deno.env.set("APIFY_API_KEY", "test-key"); const state = createSession("test");
    globalThis.fetch = async target => { if (String(target).includes("/acts/")) { starts++; throw Error("connection lost"); } return Response.json({ archived_snapshots: {} }); };
    const old = metadataPage({ url }, "unavailable");
    await reserveRead({ url }, old, Date.now() + 20000, state, async () => {}, null);
    await reserveRead({ url }, old, Date.now() + 20000, state, async () => {}, null);
    equal(starts, 1); equal(state.diagnostics.access[0].status, "uncertain");
  } finally { globalThis.fetch = oldFetch; if (oldKey === undefined) Deno.env.delete("APIFY_API_KEY"); else Deno.env.set("APIFY_API_KEY", oldKey); }
});

Deno.test("archive lookup must identify the exact original URL and a valid capture", () => {
  const original = "https://news.example.org/story";
  const response = (target = original, timestamp = "20261203120000") => ({ archived_snapshots: { closest: { available: true, status: "200", timestamp, url: `https://web.archive.org/web/${timestamp}/${target}` } } });
  equal(archiveSnapshot(response(), original)?.capturedAt, "2026-12-03T12:00:00.000Z");
  equal(archiveSnapshot(response("https://news.example.org/"), original), null);
  equal(archiveSnapshot(response("http://127.0.0.1/x"), original), null);
  equal(archiveSnapshot(response(original, "20260231120000"), original), null);
  equal(archiveSnapshot({ archived_snapshots: { closest: { available: true, status: "200", timestamp: "20261203120000", url: "not a URL" } } }, original), null);
});

Deno.test("a capture timestamp cannot establish the original publication time", () => {
  const page = { ...metadataPage({ url: "https://news.example.org/story" }), access: "readable" as const, excerpt: "Archived full text of the original article.",
    accessProof: { method: "archive" as const, url: "https://web.archive.org/web/20261203120000id_/https://news.example.org/story", capturedAt: "2026-12-03T12:00:00Z", checkedAt: "2026-12-06T10:00:00Z" } };
  equal(timeline([page], new Map(), { from: "2026-12-01", through: "2026-12-06" }).earliestId, null);
});

Deno.test("a known Apify run survives a crash between saving its start response and its handle", async () => {
  const oldFetch = globalThis.fetch, oldKey = Deno.env.get("APIFY_API_KEY");
  try {
    Deno.env.set("APIFY_API_KEY", "test-key"); const state = createSession("test");
    state.diagnostics.access.push({ url, route: "apify", status: "starting" });
    state.operations["apify-start:" + urlKey(url)] = { status: "done", value: { data: { id: "ExistingRunId12345", defaultDatasetId: "ExistingDataset123" } } };
    globalThis.fetch = async target => {
      if (String(target).includes("/acts/")) throw Error("A second paid start is forbidden");
      return String(target).includes("/actor-runs/") ? Response.json({ data: { status: "SUCCEEDED" } }) : Response.json([record()]);
    };
    const page = await reserveRead({ url }, metadataPage({ url }, "unavailable"), Date.now() + 20000, state, async () => {}, null);
    equal(page.accessProof?.runId, "ExistingRunId12345");
  } finally { globalThis.fetch = oldFetch; if (oldKey === undefined) Deno.env.delete("APIFY_API_KEY"); else Deno.env.set("APIFY_API_KEY", oldKey); }
});

Deno.test("the third archive lookup remains available for a cited URL on a later pass", async () => {
  const previous = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async target => {
    const url = new URL(String(target));
    if (url.hostname !== "archive.org") throw Error("Unexpected request");
    calls.push(url.searchParams.get("url")!);
    return Response.json({ archived_snapshots: {} });
  };
  try {
    const session = createSession("archive-priority");
    for (const [path, cited] of [["one", false], ["two", false], ["three", false], ["original", true]] as const) {
      const url = "https://paper.example.org/" + path;
      const page = { ...metadataPage({ url }, "unavailable"), transport: { phase: "complete" as const, status: 404, milliseconds: 1 } };
      await reserveRead({ url }, page, Date.now() + 10000, session, async () => {}, null, null, { topic: "News report", variants: [], cited });
    }
    equal(calls.map(url => new URL(url).pathname), ["/one", "/two", "/original"]);
  } finally { globalThis.fetch = previous; }
});
