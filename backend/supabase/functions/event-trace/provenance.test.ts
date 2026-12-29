import { directAttribution, extractSourceMentions, provenanceGraph, sourceIdentity } from "./attribution.ts";
import { metadataPage, readPage, readTelegramPost, publicSourceUrl, urlKey } from "./core.ts";
import { resumeSession, trace } from "./trace.ts";

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function ok(value: unknown) { if (!value) throw new Error("Assertion failed"); }
const root = "https://news.example.org/warehouse";
const topic = "Warehouse fire in Harbor District";
function page(url: string, publisher: string, html: string, time = "2026-12-02T12:00:00Z") {
  return readPage(`<html><head><meta property="og:site_name" content="${publisher}"><meta property="article:published_time" content="${time}"></head><body><article><h1>${topic}</h1>${html}</article></body></html>`, url, { url });
}
function adapters(pages: Map<string, ReturnType<typeof page>>, search: (query: string) => Array<{ url: string; title?: string; excerpt?: string }> = () => []) {
  return { tavily: async (query: string) => search(query), brightSearch: async () => ({ hits: [], failures: 0 }),
    cloudflareConfigured: () => false, eventModel: async () => null,
    openArticle: async (candidate: { url: string }) => pages.get(candidate.url) || metadataPage(candidate, "unavailable") };
}
const input = { task: root, window: { from: "2026-12-01", through: "2026-12-03" }, locale: "ru" as const };

Deno.test("named attributions are extracted from reporting grammar in multiple languages", () => {
  for (const [text, name] of [
    ["Как сообщает Северное Агентство, сведения поступили утром.", "Северное Агентство"],
    ["По данным Анны Ивановой, документы появились вчера.", "Анны Ивановой"],
    ["According to Aster Press, a notice was published.", "Aster Press"],
    ["Bridge Watch reported a warehouse fire.", "Bridge Watch"],
    ["Selon Le Journal, le document est publié.", "Le Journal"],
    ["Według Nowa Gazeta, opublikowano dokument.", "Nowa Gazeta"],
    ["Laut Hafen Presse, erschien die Meldung gestern.", "Hafen Presse"],
    ["Según Costa Diario, se publicó el documento.", "Costa Diario"],
    ["据中華通信报道，文件昨日公开。", "中華通信"],
  ]) ok(extractSourceMentions(text).some(source => source.name === name));
});

Deno.test("a reporter role and quoted employer do not replace the reporter's name", () => {
  const text = "Сообщил корреспондент «Городской Газеты» Алексей Волков. Документ опубликован вчера.";
  const source = extractSourceMentions(text).find(source => source.name === "Алексей Волков");
  ok(source?.evidence.includes("Сообщил корреспондент"));
  ok(sourceIdentity({ name: "Анны Ивановой", evidence: "По данным Анны Ивановой" }, { publisher: "Blog", authors: ["Анна Иванова"], url: root }));
  equal(sourceIdentity({ name: "Aster Press", evidence: "According to Aster Press" }, { publisher: "Unrelated News", url: root }), null);
  equal(sourceIdentity({ name: "Aster Press", evidence: "According to Aster Press" }, { publisher: "Other Press", url: root }), null);
});

Deno.test("a joint attribution keeps both named predecessors", () => {
  equal(extractSourceMentions("According to Aster Press and Bridge Watch, the notice was published.").map(source => source.name), ["Aster Press", "Bridge Watch"]);
});

Deno.test("unnamed source descriptions remain unresolved without consuming targeted search calls", async () => {
  const pages = new Map([[root, page(root, "District News", "<p>According to witnesses, a warehouse fire in Harbor District led to an evacuation.</p>")]]);
  const queries: string[] = [];
  const result = await trace(input, async () => {}, adapters(pages, query => { queries.push(query); return []; }));
  ok(result.provenance?.unresolved.some(source => source.reason === "unnamed"));
  equal(queries.some(query => query.startsWith("witnesses ")), false);
});

Deno.test("named predecessors are checked before a long list of ordinary external links", async () => {
  const target = "https://bridge.example.org/notice";
  const links = Array.from({ length: 23 }, (_, i) => `<p>Additional reading <a href="https://other${i}.example.org/read">background ${i}</a>.</p>`).join("");
  const pages = new Map([[root, page(root, "District News", "<p>According to Bridge Watch, a warehouse fire in Harbor District led to an evacuation.</p>" + links)],
    [target, page(target, "Bridge Watch", "<p>Warehouse fire in Harbor District: evacuation notice.</p>")]]);
  const opened: string[] = [];
  const a = adapters(pages, query => query.includes("Bridge Watch") ? [{ url: target }] : []);
  await trace(input, async () => {}, { ...a, openArticle: async candidate => { opened.push(candidate.url); return a.openArticle(candidate); } });
  equal(opened[1], target);
});

Deno.test("a generic social heading uses its event context for foreign predecessor links", async () => {
  const target = "https://blog.example.org/transcript";
  const seed = page(root, "Observer", `<p>МОСКВА. Елена Морозова и Иван Петров обсудили международный саммит.</p><p><a href="${target}">document</a></p>`);
  seed.title = "Документ";
  const source = page(target, "Blog", "<p>Elena Morozova and Ivan Petrov discussed the international summit.</p>");
  source.title = "Elena Morozova and Ivan Petrov summit transcript";
  const result = await trace(input, async () => {}, { ...adapters(new Map([[root, seed], [target, source]])),
    eventModel: async () => ({ queries: ["Elena Morozova Ivan Petrov summit transcript"] }),
  });
  ok(result.entries.some(entry => entry.url === target));
  ok(result.provenance?.edges.some(edge => edge.basis === "link"));
});

Deno.test("Telegram retains a plain external article link with exact evidence", () => {
  const post = "https://t.me/harbor_observer/42";
  const article = "https://blog.example.org/original";
  const parsed = readTelegramPost(`<div data-post="harbor_observer/42"><a class="tgme_widget_message_owner_name">Harbor Observer</a><div class="tgme_widget_message_text">Warehouse fire in Harbor District. Original document: <a href="${article}">full transcript</a>.</div><time datetime="2026-12-02T11:00:00Z"></time></div>`, post, { url: post });
  equal(parsed?.links[0].url, article);
  equal(parsed?.links[0].kind, "source_link");
  ok(parsed?.links[0].evidence?.includes("Original document:"));
});

Deno.test("source evidence near the end of an article is retained beyond the lead", () => {
  const text = "A descriptive paragraph about the emergency response and the evacuation of the warehouse. ".repeat(24);
  const parsed = page(root, "District News", `<p>${text}</p><p>According to Bridge Watch, the original notice contains the evacuation order.</p>`);
  ok(parsed.sourceMentions?.some(source => source.name === "Bridge Watch"));
  ok(parsed.text && parsed.text.length > 1700);
});

Deno.test("source links in div-based article bodies retain their attribution context", () => {
  const original = "https://blog.example.org/notice";
  const parsed = page(root, "District News", `<div>According to <a href="${original}">Bridge Watch</a>, the warehouse evacuation notice was published this morning.</div>`);
  equal(parsed.links.find(link => link.url === original)?.kind, "citation");
  ok(parsed.links.find(link => link.url === original)?.evidence?.includes("According to"));
});

Deno.test("the source queue follows a chain longer than two fixed passes before broad search", async () => {
  const urls = [root, ...Array.from({ length: 5 }, (_, i) => `https://archive${i}.example.org/source`)];
  const pages = new Map(urls.map((url, index) => [url, page(url, `Bulletin ${index}`,
    index < urls.length - 1 ? `<p>According to <a href="${urls[index + 1]}">Bulletin ${index + 1}</a>, the original evacuation notice was published.</p>` : "<p>Original warehouse evacuation notice for Harbor District.</p>", `2026-12-02T0${9 - index}:00:00Z`)]));
  const events: string[] = [];
  const saved: number[] = [];
  const a = adapters(pages);
  const result = await trace(input, async (_stage, checkpoint) => { saved.push(checkpoint.entries.length); }, { ...a,
    tavily: async () => { events.push("search"); return []; },
    openArticle: async candidate => { events.push(candidate.url); return a.openArticle(candidate); },
  });
  equal(result.entries.length, 6);
  equal(result.provenance?.edges.length, 5);
  equal(result.provenance?.unresolved.length, 0);
  ok(events.indexOf(urls[5]) < events.indexOf("search"));
  ok(saved.some(size => size > 1 && size < 6));
});

Deno.test("a named source without a link is resolved by publisher identity and event content", async () => {
  const target = "https://bridge.example.org/notice";
  const pages = new Map([[root, page(root, "District News", "<p>According to Bridge Watch, a warehouse fire in Harbor District led to an evacuation.</p>")],
    [target, page(target, "Bridge Watch", "<p>The warehouse fire in Harbor District led to an evacuation.</p>")]]);
  const queries: string[] = [];
  const result = await trace(input, async () => {}, adapters(pages, query => {
    queries.push(query); return query.includes("Bridge Watch") ? [{ url: target }] : [];
  }));
  const edge = result.provenance?.edges.find(edge => edge.basis === "named");
  ok(edge?.identityEvidence?.includes("Bridge Watch"));
  ok(edge?.evidence.includes("According to Bridge Watch"));
  equal(result.entries.find(entry => entry.url === root)?.citations, []);
  ok(queries[0].includes("Bridge Watch"));
  ok(result.search.tavily <= 5);
  ok(result.provenance?.unresolved.some(source => source.reason === "candidate_only"));
});

Deno.test("a predecessor discovered after the targeted search is matched without repeating the download", async () => {
  const target = "https://bridge.example.org/late-found";
  const pages = new Map([[root, page(root, "District News", "<p>According to Bridge Watch, a warehouse fire in Harbor District led to evacuation.</p>")],
    [target, page(target, "Bridge Watch", "<p>Warehouse fire in Harbor District: evacuation notice.</p>")]]);
  const opened: string[] = [];
  const a = adapters(pages, query => query.startsWith("Bridge Watch") ? [] : [{ url: target }]);
  const result = await trace(input, async () => {}, { ...a, openArticle: async candidate => { opened.push(candidate.url); return a.openArticle(candidate); } });
  ok(result.provenance?.edges.some(edge => edge.basis === "named"));
  equal(opened.filter(url => url === target).length, 1);
});

Deno.test("source queues preserve an explicit predecessor outside the selected publication window", async () => {
  const target = "https://archive.example.org/older";
  const pages = new Map([[root, page(root, "District News", `<p>According to <a href="${target}">Archive Notice</a>, the warehouse was evacuated.</p>`)],
    [target, page(target, "Archive Notice", "<p>Original notice about the warehouse evacuation in Harbor District.</p>", "2026-11-25T08:00:00Z")]]);
  const result = await trace(input, async () => {}, adapters(pages));
  equal(result.entries.find(entry => entry.url === target)?.outsideWindow, true);
  ok(result.provenance?.edges.length);
});

Deno.test("the page budget leaves a visible unresolved predecessor rather than a fabricated root", async () => {
  const urls = [root, ...Array.from({ length: 24 }, (_, i) => `https://source${i}.example.org/notice`)];
  const pages = new Map(urls.map((url, index) => [url, page(url, `Bulletin ${index}`,
    index < urls.length - 1 ? `<p>According to <a href="${urls[index + 1]}">Bulletin ${index + 1}</a>, the warehouse was evacuated.</p>` : "<p>Original notice.</p>")]));
  const provider = adapters(pages);
  let result = await trace(input, async () => {}, provider);
  const retained = result.entries.map(entry => entry.url);
  equal(result.checked, 7);
  for (const expected of [14, 20]) {
    ok(result.continuation?.available);
    result = await trace(input, async () => {}, provider, undefined, structuredClone(result._session));
    equal(result.checked, expected);
    ok(retained.every(url => result.entries.some(entry => entry.url === url)));
  }
  ok(result.provenance?.unresolved.some(source => source.reason === "budget"));
  equal(result.provenance?.terminalIds, []);
});

Deno.test("a pre-upgrade checkpoint restores reported pages across redirects and excludes other cached hits", async () => {
  const source = "https://report.example.org/notice", alias = "https://report.example.org/amp/notice";
  const noise = "https://report.example.org/biography";
  const provider = adapters(new Map([[root, page(root, "Gazette", "<p>Warehouse fire in Harbor District.</p>")]]));
  const previous = await trace(input, async () => {}, provider);
  const witness = page(source, "Dispatch", "<p>Warehouse fire in Harbor District.</p>");
  const session = previous._session!;
  delete session.accepted;
  session.pages[urlKey(alias)] = witness;
  session.pages[urlKey(noise)] = page(noise, "Profile", "<p>Unrelated profile.</p>");
  previous.entries.push({ ...witness, id: "S02", outsideWindow: false, citations: [] });
  const next = await trace(input, async () => {}, provider, undefined, resumeSession(previous));
  equal(next.entries.map(entry => entry.url).sort(), [root, source].sort());
});

Deno.test("a body mention alone cannot turn a secondary report into the named publisher", async () => {
  const copy = "https://copy.example.org/notice";
  const pages = new Map([[root, page(root, "District News", "<p>According to Bridge Watch, a warehouse fire in Harbor District led to evacuation.</p>")],
    [copy, page(copy, "Other Publisher", "<p>Bridge Watch covered the warehouse fire in Harbor District.</p>")]]);
  const result = await trace(input, async () => {}, adapters(pages, () => [{ url: copy }]));
  equal(result.provenance?.edges.some(edge => edge.basis === "named"), false);
  ok(result.provenance?.unresolved.some(source => source.name === "Bridge Watch" && source.reason === "not_found"));
});

Deno.test("two matching publications by a named publisher remain ambiguous", async () => {
  const urls = ["https://bridge.example.org/one", "https://bridge.example.org/two"];
  const pages = new Map([[root, page(root, "District News", "<p>According to Bridge Watch, a warehouse fire in Harbor District led to evacuation.</p>")],
    ...urls.map(url => [url, page(url, "Bridge Watch", "<p>Warehouse fire in Harbor District: evacuation notice.</p>")] as const)]);
  const result = await trace(input, async () => {}, adapters(pages, () => urls.map(url => ({ url }))));
  equal(result.provenance?.edges.some(edge => edge.basis === "named"), false);
  ok(result.provenance?.unresolved.some(source => source.reason === "ambiguous"));
});

Deno.test("a dead predecessor is preserved as an unresolved source instead of a false terminal", async () => {
  const dead = "https://archive.example.org/missing";
  const result = await trace(input, async () => {}, adapters(new Map([[root, page(root, "District News", `<p>According to <a href="${dead}">Archive Notice</a>, the warehouse was evacuated.</p>`)]])));
  ok(result.provenance?.unresolved.some(source => source.url === dead && source.reason === "unavailable"));
  equal(result.provenance?.status, "partial");
});

Deno.test("documents are preserved as evidence links without pretending to read their contents", () => {
  const pdf = "https://agency.example.org/original.pdf";
  equal(publicSourceUrl(pdf), pdf);
  equal(publicSourceUrl("http://127.0.0.1/private.pdf"), null);
  equal(publicSourceUrl("https://agency.example.org/download.exe"), null);
  const graph = provenanceGraph([{ id: "a", url: root, access: "readable", published: null,
    sources: [{ url: pdf, evidence: "Original document", basis: "attribution", reason: "unsupported" }] }], urlKey);
  equal(graph.unresolved[0].reason, "unsupported");
  equal(urlKey(root + "?source=rss-author&utm_source=feed"), urlKey(root));
  ok(urlKey(root + "?id=one") !== urlKey(root + "?id=two"));
});

Deno.test("mutual citations expose a cycle and cannot prove an origin", () => {
  const urls = [root, "https://copy.example.org/warehouse"];
  const graph = provenanceGraph(urls.map((url, i) => ({ id: String(i), url, access: "readable" as const, published: null,
    sources: [{ url: urls[1 - i], evidence: "According to the other publication", basis: "attribution" as const }] })), urlKey);
  equal(graph.status, "partial");
  equal(graph.terminalIds, []);
  ok(graph.unresolved.some(source => source.reason === "cycle"));
});

Deno.test("publication order and identical text alone create no borrowing edge", () => {
  const graph = provenanceGraph([root, "https://mirror.example.org/version"].map((url, i) => ({ id: String(i), url,
    access: "readable" as const, published: `2026-12-0${i + 1}T00:00:00Z`, sources: [] })), urlKey);
  equal(graph.edges, []);
});

Deno.test("an attribution verb cannot promote every nearby country or biography link", () => {
  equal(directAttribution("Президент Франции поговорил с премьером Великобритании, сообщил корреспондент Александр Волков.", "Франции"), false);
  equal(directAttribution("По данным Северного Агентства, опубликован документ.", "Северного Агентства"), true);
  equal(directAttribution("Bridge Watch reported the original notice.", "Bridge Watch"), true);
});
Deno.test("an incoming author link can identify a named intermediary, while a body mention cannot", async () => {
  const post="https://t.me/harbor_reporter/42", reference="https://press.example.org/warehouse";
  const quote="The original warehouse evacuation notice explicitly describes the fire response and the emergency operation in Harbor District this morning.";
  const pages=new Map([
    [root,page(root,"District News",`<p>According to Elena Morozova, the warehouse fire was reported.</p><p>${quote}</p>`)],
    [reference,page(reference,"Regional News",`<p>According to <a href="${post}">Elena Morozova</a>, the warehouse evacuation notice was published.</p>`)],
    [post,page(post,"Harbor Reporter",`<p>${quote}</p>`)],
  ]);
  const result=await trace(input,async()=>{},adapters(pages,()=>[{url:reference}]));
  const a=result.entries.find(p=>p.url===root),b=result.entries.find(p=>p.url===post);
  ok(a&&b);const edge=result.provenance?.edges.find(e=>e.fromId===a!.id&&e.toId===b!.id&&e.basis==="named");
  ok(edge?.identityEvidence?.includes(reference));
});

Deno.test("a Telegram byline needs both clear ownership and a shared passage for a named edge", async () => {
  const post = "https://t.me/harbor_reporter/74";
  const reference = "https://desk.example.org/news/update";
  const quote = "The original warehouse evacuation notice explicitly describes the fire response and the emergency operation in Harbor District this morning.";
  for (const [credit, passage, expected] of [
    ["Морозова в своём", quote, true],
    ["Морозова в своём", "Another dispatch about the warehouse fire.", false],
    ["Морозова рассказала о публикации в", quote, false],
    ["Иванова в своем", quote, false],
    ["Ирина Морозова в своем", quote, false],
  ] as const) {
    const pages = new Map([
      [root, page(root, "Daily News", "<p>Как сообщает журналист Елена Морозова, началась эвакуация.</p><p>" + quote + "</p>")],
      [reference, page(reference, "Regional News", '<p>Вчера ' + credit + ' <a href="' + post + '">Telegram</a>-канале написала о пожаре.</p>')],
      [post, page(post, "Harbor Reporter", "<p>" + passage + "</p>")],
    ]);
    const result = await trace(input, async () => {}, adapters(pages, () => [{ url: reference }]));
    const origin = result.entries.find(e => e.url === root);
    const target = result.entries.find(e => e.url === post);
    ok(origin && target);
    const named = result.provenance?.edges.find(e => e.fromId === origin?.id && e.toId === target?.id && e.basis === "named");
    equal(Boolean(named), expected);
    if (expected) ok(named?.identityEvidence?.includes(reference));
  }
});
