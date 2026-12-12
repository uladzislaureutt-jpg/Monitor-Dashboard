import { coverageQueries, earlyMarkets, refineNews, splitNews } from "./coverage.ts";
import { trace } from "./trace.ts";
import { makeNewsSearch } from "./newscatcher.ts";
import { candidateUrl, metadataPage, readPage, urlKey } from "./core.ts";
function equal(a: unknown, b: unknown) { if (JSON.stringify(a) !== JSON.stringify(b)) throw Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); }
function ok(a: unknown) { if (!a) throw Error("Assertion failed"); }
const task = "Elena Morozova and Ivan Petrov summit transcript";
const input = { task, window: { from: "2026-12-01", through: "2026-12-03" }, locale: "ru" as const };
const adapters = { tavily: async () => [], openArticle: async (c: { url: string }) => metadataPage(c), brightSearch: async () => ({ hits: [], failures: 0 }), cloudflareConfigured: () => false, eventModel: async () => null };

Deno.test("international queries retain the event participants and diversify languages", () => {
  const rows = coverageQueries(task, [task, "Elena Morozova Ivan Petrov entretien sommet"], [
    { query: "Elena Morozova Ivan Petrov entretien sommet", language: "fr" },
    { query: "Elena Morozova Ivan Petrov Gespräch Gipfel", language: "de" },
    { query: "Japanese conversation club", language: "ja" },
    { query: "Elena Morozova Ivan Petrov summit transcript", language: "fr" },
  ]);
  equal(rows.map(r => r.language), ["fr", "de", "fr"]);
  equal(rows.some(r => r.query.includes("Japanese")), false);
});

Deno.test("circulation mentioned by a dated source searches the preceding days in the cited markets", async () => {
  const root = "https://desk.example.org/story", original = "https://document.example.org/Morozova-and-Petrov-transcript";
  const title = "Опубликована стенограмма разговора Морозовой и Петрова";
  const html = '<article><h1>' + title + '</h1><p>Текст появился во французских и польских изданиях.</p></article>';
  const seed = { ...readPage(html, root, { url: root }), published: "2026-12-02T00:10:00Z" };
  equal(earlyMarkets([{ ...seed, text: "Во Франции и Польше состоялись переговоры. Позже о них написали газеты." }], input.window), null);
  equal(earlyMarkets([seed], { from: "2026-12-02", through: "2026-12-02" }), null);
  const requests: string[] = [];
  const result = await trace({ ...input, task: root }, async () => {}, { ...adapters,
    tavily: async () => [{ url: "https://desk.example.org/update", title: "Marozova and Petrov discuss summit", excerpt: "Elena Morozova and Ivan Petrov discussed the summit." }],
    brightSearch: async (queries, country, dates, _limit, count) => {
      count(); equal(dates, { from: "2026-12-01", through: "2026-12-01" }); requests.push(country + ":" + queries[0]);
      return { hits: country === "pl" ? [{ url: original, title: "Transcript of the conversation between …" }] : [], failures: 0 };
    }, openArticle: async c => c.url === root ? seed : c.url === original ?
      { ...readPage('<article><h1>Morozova and Petrov publish transcript</h1><p>Morozova and Petrov publish transcript</p></article>', original, c), published: "2026-12-01T09:00:00Z" } : metadataPage(c) });
  equal(requests.sort(), ["fr:Morozova Petrov transcription conversation","pl:Morozova Petrov transkrypcja rozmowy"]);
  ok(result.entries.some(e => e.url === original)); equal(result.earliestId, result.entries.find(e => e.url === original)?.id);
});

Deno.test("noisy news pagination stops and tries one narrower event query", async () => {
  const queries: string[] = [];
  const result = await trace(input, async () => {}, { ...adapters, newscatcherConfigured: () => true,
    eventModel: async () => ({ news: { terms: [["Elena Morozova"], ["Ivan Petrov"]] } }),
    newscatcherPage: async (focus, page, _deadline, attempt) => {
      attempt(); equal(page, 1); queries.push(focus.query);
      return { hits: Array.from({ length: 100 }, (_, i) => ({ url: `https://unrelated.example.org/${i}`, title: "Japanese conversation club", excerpt: "University meetings and unrelated news.", publishedHint: "2026-12-02T12:00:00Z", countryHint: "US" })), more: true, incomplete: true };
    },
  });
  equal(queries.length, 2); ok(queries[1].includes('AND ("summit")'));
  equal(result.search.newscatcher, 2); equal(result.diagnostics?.newsCredits, 10); equal(result.entries, []);
});

Deno.test("overflowing relevant news is split toward earlier intervals within eight requests", async () => {
  const intervals: string[][] = [];
  const result = await trace(input, async () => {}, { ...adapters, newscatcherConfigured: () => true,
    eventModel: async () => ({ news: { terms: [["Elena Morozova"], ["Ivan Petrov"]] } }),
    newscatcherPage: async (focus, _page, _deadline, attempt) => {
      attempt(); intervals.push([focus.from, focus.through]);
      return { hits: Array.from({ length: 100 }, (_, i) => ({ url: `https://news.example.org/${i}`, title: task, excerpt: task, publishedHint: "2026-12-02T12:00:00Z", countryHint: "GB" })), more: true, incomplete: true };
    },
  });
  equal(intervals.length, 8); equal(intervals[1][0], intervals[0][0]); ok(intervals[1][1] < intervals[0][1]);
  equal([result.search.newscatcher, result.search.newscatcherStatus], [8, "partial"]);
});

Deno.test("news interval splitting preserves every millisecond and refinement keeps the existing anchors", () => {
  const focus = { query: '("Elena Morozova") AND ("Ivan Petrov")', groups: [["Elena Morozova"], ["Ivan Petrov"]], from: "2026-12-01T00:00:00Z", through: "2026-12-03T23:59:59.999Z" };
  const split = splitNews(focus)!;
  equal(Date.parse(split[1].from) - Date.parse(split[0].through), 1);
  equal([split[0].from, split[1].through], [focus.from, focus.through]);
  ok(refineNews(focus, task)?.query.startsWith(focus.query));
});

Deno.test("archive search results identify the underlying publication rather than another publisher", () => {
  const original = "https://blog.example.org/original";
  equal(candidateUrl("https://web.archive.org/web/2026/" + original), original);
  equal(urlKey("https://archive.ph/newest/" + original), urlKey(original));
  equal(candidateUrl("https://web.archive.org/web/20261203120000/http://127.0.0.1/private"), null);
});

Deno.test("attribution does not turn a biography, tag page or unrelated earlier event into a predecessor", async () => {
  const root = "https://news.example.org/episode", bio = "https://reference.example.org/biography", profile = "https://reference.example.org/authors/elena", unrelated = "https://news.example.org/old";
  const pages = new Map([
    [root, readPage(`<article><h1>${task}</h1><p>According to <a href="${profile}">Elena Morozova</a>, the summit transcript was published. Read her <a href="${bio}">biography</a> and an <a href="${unrelated}">earlier report</a>.</p></article>`, root, { url: root })],
    [bio, readPage('<article><h1>Elena Morozova biography</h1><p>The reporter studied journalism, worked in several cities and writes about politics.</p></article>', bio, { url: bio })],
    [unrelated, readPage('<article><h1>Elena Morozova and Boris Fedorov visit another summit</h1><p>The report describes an unrelated meeting from a different year.</p></article>', unrelated, { url: unrelated })],
  ]);
  const opened: string[] = [];
  const result = await trace({ ...input, task: root }, async () => {}, { ...adapters, openArticle: async c => { opened.push(c.url); return pages.get(c.url) || metadataPage(c); } });
  equal(result.entries.map(p => p.url), [root]); equal(opened.includes(profile), false);
  ok(result.diagnostics?.rejected.some(p => p.url === bio && p.reason === "event_mismatch"));
});

Deno.test("continuation reuses paid searches and cached pages while recovering a pending predecessor", async () => {
  const root = "https://news.example.org/report", post = "https://t.me/harbor_news/42", original = "https://agency.example.org/notice";
  let searches = 0; const opened: string[] = []; let phase = 0;
  const a = { ...adapters,
    tavily: async () => { searches++; return []; },
    openArticle: async (c: { url: string }) => { opened.push(c.url); return c.url === root
      ? readPage(`<article><h1>${task}</h1><p>According to <a href="${post}">Harbor News</a>, the summit transcript was published.</p></article>`, root, c)
      : c.url === original ? readPage(`<article><h1>${task}</h1><p>Original transcript of the summit between Elena Morozova and Ivan Petrov.</p></article>`, original, c) : metadataPage(c, "unavailable"); },
    reserveRead: async (c: { url: string }, old: ReturnType<typeof metadataPage>, _deadline: number, state: import("./recovery.ts").TraceSession) => {
      if (c.url !== post) return old;
      if (!phase) { if (!state.diagnostics.access.length) state.diagnostics.access.push({ url: c.url, route: "apify", status: "pending", runId: "KnownRunIdentifier1", datasetId: "KnownDatasetId123" }); return old; }
      state.diagnostics.access[0].status = "read";
      return readPage(`<article><h1>${task}</h1><p>According to <a href="${original}">Harbor Authority</a>, the summit transcript was published.</p></article>`, post, c);
    },
  };
  const request = { ...input, task: root };
  const first = await trace(request, async () => {}, a);
  ok(first.continuation?.available); const spent = searches; phase = 1;
  const second = await trace(request, async () => {}, a, undefined, JSON.parse(JSON.stringify(first._session)));
  ok(searches <= spent + 1); equal(opened.filter(url => url === root).length, 1); equal(opened.filter(url => url === post).length, 1);
  const firstQueries = first.diagnostics!.queries.map(q => q.query);
  equal(second.diagnostics!.queries.filter(q => firstQueries.includes(q.query)).length, firstQueries.length);
  ok(second.entries.some(entry => entry.url === original)); equal(second.continuation?.pass, 2);
  ok(second.search.tavily <= 5); equal(second.diagnostics?.access.length, 1);
});

Deno.test("a blocked foreign search result can be recovered, but its index timestamp is never used", async () => {
  const url = "https://press.example.fr/notice";
  const result = await trace(input, async () => {}, { ...adapters,
    tavily: async () => [{ url, title: task, excerpt: task }],
    reserveRead: async c => readPage(`<article><h1>${task}</h1><meta property="article:published_time" content="2026-12-02T10:20:30Z"><p>Elena Morozova and Ivan Petrov summit transcript was published with the complete text.</p></article>`, c.url, c),
  });
  equal(result.entries.map(p => [p.url, p.published]), [[url, "2026-12-02T10:20:30.000Z"]]);
});
Deno.test("a quoted predecessor may name its second participant after the short search lead", async () => {
  const root = "https://press.example.org/summary", source = "https://source.example.org/document";
  const title = "Elena Morozova and Ivan Petrov summit transcript";
  const parent = readPage(`<article><h1>${title}</h1><p>According to <a href="${source}">the original transcript</a>, the summit was discussed.</p></article>`, root, {url:root});
  const original = readPage(`<article><h1>Elena Morozova telephone conversation</h1><p>Elena Morozova opened the summit discussion. ${"A detailed preamble describes international affairs and the meeting agenda. ".repeat(9)} Ivan Petrov then answered with the full transcript of the summit conversation.</p></article>`, source, {url:source});
  const result = await trace({...input,task:root},async()=>{}, {...adapters, openArticle:async c=>c.url===root?parent:original, eventModel:async()=>({queries:[title]})});
  ok(result.entries.some(entry=>entry.url===source));
});


Deno.test("cross-script coverage requires independent name anchors and keeps foreign queries", () => {
  const base = "Жеребьёвка отбора Евро-2028 в Белфасте";
  equal(coverageQueries(base, [], [
    { query: "Euro 2028 qualifying draw Belfast", language: "en" },
    { query: "Euro 2028 Auslosung Belfast", language: "de" },
    { query: "Belfast music festival", language: "en" },
  ]).map(row => row.language), ["en", "de"]);
});

Deno.test("a descriptive blocked URL yields a search clue, never publisher text", async () => {
  const blocked = "https://press.example.org/2025/03/river-bridge-evacuation-notice/";
  const queries: string[] = [];
  const result = await trace({ ...input, task: blocked }, async () => {}, { ...adapters,
    tavily: async query => { queries.push(query); return []; } });
  ok(queries.includes("river bridge evacuation notice"));
  equal(result.entries.map(row => [row.access, row.published]), [["metadata", null]]);
  equal(result.earliestId, null);
});

Deno.test("an index excerpt cannot turn an empty publisher response into a readable lead", () => {
  const page = readPage("<html><title>Document</title></html>", "https://press.example.org/story",
    { url: "https://press.example.org/story", title: task, excerpt: task });
  equal(page.access, "metadata"); equal(page.excerpt, "");
});

Deno.test("exact Telegram embeds belong to the article, including embedded posts without anchors", () => {
  const url = "https://press.example.org/story";
  const page = readPage('<article><p>Официальное сообщение о закрытии моста.</p>' +
    '<script async data-telegram-post="bridge_news/75" src="https://telegram.org/js/telegram-widget.js"></script>' +
    '<aside><iframe src="https://t.me/another_news/99?embed=1"></iframe></aside></article>', url, { url });
  equal(page.links.map(link => [link.url, link.kind]), [["https://t.me/bridge_news/75", "source_link"]]);
});

Deno.test("when multilingual planning is unavailable a short query translation is journalled once", async () => {
  const request = { ...input, task: "Елена Морозова и Иван Петров обсудили саммит" };
  let translations = 0;
  const sent: string[] = [];
  const a = { ...adapters, translateQuery: async () => { translations++; return "Elena Morozova Ivan Petrov summit"; },
    tavily: async (q: string) => { sent.push(q); return []; } };
  const first = await trace(request, async () => {}, a);
  await trace(request, async () => {}, a, undefined, structuredClone(first._session));
  equal(translations, 1); equal(sent.filter(q => q === "Elena Morozova Ivan Petrov summit").length, 1);
  ok(first.diagnostics?.languages.includes("en"));
});

Deno.test("index search retains the two named participants of a headline without a model plan", () => {
  const headline = "Опубликована стенограмма разговора Макрона и Бернема";
  const query = makeNewsSearch(headline, headline, null, input.window);
  equal(query?.groups.slice(0, 2), [["макрона"], ["бернема"]]);
  const byLanguage = { terms: [["Rivers", "Summit", "Bridge"], ["реки", "саммит", "мост"]] };
  equal(makeNewsSearch(headline, headline, byLanguage, input.window)?.groups, query?.groups);
});

Deno.test("a Telegram attribution searches the quoted words and skips other channels' directories", async () => {
  const root = "https://district.example.org/story", wrong = "https://t.me/s/other_news?before=245";
  const title = "Елена Морозова объявила о закрытии моста";
  const quoted = "Движение через мост в воскресенье будет полностью остановлено";
  const page = readPage('<article><h1>' + title + '</h1><p>Как сообщает Елена Морозова, в своем Telegram-канале она упомянула "Мост". «"' + quoted + '", — говорится в сообщении.</p></article>', root, { url: root });
  const opened: string[] = [], queries: string[] = [];
  await trace({ ...input, task: root }, async () => {}, { ...adapters,
    openArticle: async c => { opened.push(c.url); return c.url === root ? page : metadataPage(c); },
    tavily: async (q, _w, _d, domains) => {
      if (!domains?.includes("t.me")) return [];
      queries.push(q); return [{ url: wrong, title: "Прочие новости", excerpt: title }];
    } });
  ok(queries[0].includes(quoted)); ok(!opened.includes(wrong));
});

Deno.test("a transliterated channel alias searches the event instead of the indexed page cursor", async () => {
  const root = "https://daily.example.org/story", title = "Опубликована стенограмма переговоров Морозовой и Петрова";
  const channel = "https://t.me/s/kovalskinews?q=" + encodeURIComponent("Морозовой"), post = "https://t.me/kovalskinews/12345";
  const page = readPage('<article><h1>' + title + '</h1><p>Об этом сообщил корреспондент Антон Ковальски в своем Telegram-канале.</p></article>', root, { url: root });
  const requests: string[] = [];
  const result = await trace({ ...input, task: root }, async () => {}, { ...adapters,
    tavily: async (_q, _w, _d, domains) => domains?.includes("t.me") ?
      [811, 955].map(n => ({ url: "https://t.me/s/kovalskinews?before=" + n, title: "KovalskiNews" })) : [],
    openArticle: async c => {
      requests.push(c.url);
      if (c.url === root) return page;
      if (c.url === channel) return { ...metadataPage(c), listing: true as const, links: [{
        url: post, label: title, publishedHint: "2026-12-02T14:10:00Z", evidence: title, kind: "related" as const,
      }] };
      return readPage('<article><h1>' + title + '</h1><p>' + title + '</p></article>', c.url, c);
    } });
  equal(requests.filter(url => url === channel).length, 1);
  ok(!requests.some(url => url.includes("before="))); ok(result.entries.some(row => row.url === post));
  ok(!result.entries.some(row => row.url === channel));
});

Deno.test("after a full pass, a publisher attribution on a discovered card is read before fresh coverage", async () => {
  const source = "https://publisher.example.org/story";
  const urls = Array.from({ length: 12 }, (_, i) => "https://desk" + i + ".example.org/story");
  const links = urls.map(url => ({ url, title: task, excerpt: task }));
  const opened: string[] = [];
  const a = { ...adapters, tavily: async () => links,
    openArticle: async (c: { url: string }) => {
      opened.push(c.url);
      const citation = c.url === urls[0] ? '<p>Информацию приводит французский портал <a href="' + source + '">Journal du soir</a>.</p>' : "";
      return readPage('<article><h1>' + task + '</h1><p>' + task + '</p>' + citation + '</article>', c.url, c);
    } };
  const first = await trace(input, async () => {}, a);
  equal(first.entries.length, 7); ok(!opened.includes(source));
  opened.length = 0;
  const next = await trace(input, async () => {}, a, undefined, structuredClone(first._session));
  equal(opened[0], source); ok(next.entries.some(p => p.url === source));
});

Deno.test("a readable channel listing with no event-period post is eligible for dated recovery", async () => {
  const channel = "https://t.me/harbor_news", post = channel + "/42";
  const root = "https://press.example.org/story";
  const body = readPage(`<article><h1>${task}</h1><p>According to <a href="${channel}">Harbor News</a>, ${task}.</p></article>`, root, { url: root });
  const listing = { ...metadataPage({ url: channel }), listing: true as const, links: [] };
  let recovered = false;
  const result = await trace({ ...input, task: root }, async () => {}, { ...adapters,
    openArticle: async c => c.url === root ? body : c.url === channel ? listing : readPage(`<article><h1>${task}</h1><p>${task}</p></article>`, post, c),
    reserveRead: async (candidate, old, _deadline, _session, _save, through, from) => {
      if (candidate.url !== channel) return old;
      equal([from, through], [input.window.from, input.window.through]); recovered = true;
      return { ...listing, links: [{ url: post, label: task, evidence: task, publishedHint: "2026-12-02T12:00:00Z", kind: "related" as const }] };
    } });
  ok(recovered); ok(result.entries.some(entry => entry.url === post)); ok(!result.entries.some(entry => entry.url === channel));
});

Deno.test("a translation with a neutral headline is linked to a dated document through an editorial credit", async () => {
  const root = "https://daily.example.org/notice", doc = "https://papers.example.org/Morozova-and-Petrov-transcript";
  const translation = "https://weekly.example.org/a-local-view";
  const dates: string[] = [];
  const result = await trace({ ...input, task: root }, async () => {}, { ...adapters,
    openArticle: async candidate => {
      const html = candidate.url === root
        ? '<h1>Опубликована стенограмма разговора Морозовой и Петрова</h1><p>Текст появился в польских изданиях.</p>'
        : candidate.url === doc ? '<h1>Morozova and Petrov transcript</h1><p>' + 'A published version of the conversation between Elena Morozova and Ivan Petrov. '.repeat(5) + '</p>'
        : '<h1>Lokalna perspektywa</h1><p>Rozmowa Eleny Mo\u00adro\u00adzovej i Ivana Pe\u00adtrova.</p><p>Na podstawie: <a href="' + doc + '">Tekst oryginalny</a></p>';
      return readPage('<article><meta property="article:published_time" content="2026-12-0' + (candidate.url === doc ? "1" : "2") + 'T10:00:00Z">' + html + '</article>', candidate.url, candidate);
    },
    brightSearch: async (_q, _c, window, _limit, count) => { count(); dates.push(window.through!); return { hits: [{ url: doc, title: "Transcript of Morozova and Petrov" }], failures: 0 }; },
    tavily: async (query, window) => query.includes('"papers.example.org"')
      ? (dates.push(window.through!), [{ url: translation, title: "Lokalna perspektywa", excerpt: "Rozmowa Eleny Morozovej i Ivana Petrova." }])
      : [{ url: root, title: "Elena Morozova and Ivan Petrov" }],
  });
  equal(dates, ["2026-12-01", "2026-12-03"]);
  const a = result.entries.find(e => e.url === translation), b = result.entries.find(e => e.url === doc);
  ok(a && b && result.provenance?.edges.some(e => e.fromId === a.id && e.toId === b.id && e.basis === "attribution" && e.evidence.includes("Na podstawie")));
});

Deno.test("an explicitly linked missing document is recovered even with an uninformative link label", async () => {
  const root = "https://weekly.example.org/story", original = "https://library.example.org/source-page";
  const result = await trace({ ...input, task: root }, async () => {}, { ...adapters,
    openArticle: async candidate => candidate.url === root
      ? readPage('<article><h1>' + task + '</h1><p>' + task + ' appeared <a href="' + original + '">here</a>.</p></article>', root, candidate)
      : metadataPage(candidate, "unavailable"),
    reserveRead: async (candidate, old, _deadline, _session, _save, _through, _from, context) => {
      if (candidate.url !== original) return old;
      equal(context?.cited, true);
      return { ...readPage('<article><h1>' + task + '</h1><p>Published document on the summit transcript.</p></article>', original, candidate),
        published: "2026-12-01T08:00:00Z", accessProof: { method: "archive", capturedAt: "2026-12-05T12:00:00Z", checkedAt: "2026-12-11T10:00:00Z", url: "https://web.archive.org/web/20261205120000/" + original } };
    },
  });
  equal(result.diagnostics?.rejected.some(row => row.url === original), false);
  ok(result.entries.some(e => e.url === original && e.accessProof?.method === "archive" && e.published?.startsWith("2026-12-01")));
});

Deno.test("an early hit found at the parse limit retains its translation search on continuation", async () => {
  const root = "https://desk.example.org/story";
  const doc = "https://documents.example.org/Morozova-and-Petrov-transcript";
  const title = "Опубликована стенограмма разговора Морозовой и Петрова";
  const seed = readPage('<article><h1>' + title + '</h1><p>Текст появился в польских изданиях.</p></article>', root, { url: root });
  const queries: string[] = [];
  const request = { ...input, task: root };
  const providers: NonNullable<Parameters<typeof trace>[2]> = {
    ...adapters,
    eventModel: async () => ({ queries: ["Morozova Petrov meeting", "Morozova Petrov talks", "Morozova Petrov summit"] }),
    openArticle: async (candidate, _deadline, budget) => {
      if (candidate.url === root) {
        return { ...seed, published: "2026-12-02T04:00:00Z", sourceMentions: [
          { name: "Harbor Post", evidence: "According to Harbor Post" },
          { name: "North Daily", evidence: "According to North Daily" },
        ] };
      }
      if (candidate.url === doc) return { ...seed, url: doc, access: "readable", published: "2026-12-01T07:00:00Z" };
      budget?.record(600);
      return metadataPage(candidate);
    },
    tavily: async query => {
      queries.push(query);
      if (query.startsWith("Harbor Post")) return [];
      if (query.startsWith("North Daily")) return [{ url: "https://north.example.org/article" }];
      return [{ url: root, title: "Elena Morozova and Ivan Petrov discussed the summit" }];
    },
    brightSearch: async (_queries, _country, _window, _limit, count) => {
      count();
      return { hits: [{ url: doc, title: "Morozova and Petrov transcript" }], failures: 0 };
    },
  };
  const first = await trace(request, async () => {}, providers);
  ok(first.continuation?.available);
  equal(queries.length, 4);
  const second = await trace(request, async () => {}, providers, undefined, first._session);
  equal(queries.filter(q => q.includes('"documents.example.org"')).length, 1);
  ok(second.entries.some(entry => entry.url === doc));
  equal(second.diagnostics?.queries.filter(q => q.provider === "bright" && q.query.includes("transkrypcja")).length, 1);
  ok(second.search.brightData <= 2);
});

Deno.test("single-day regional circulation verifies a neutral headline and follows its citation without a web hit", async () => {
  const root = "https://desk.example.ru/story", report = "https://journal.example.org/new-rules";
  const original = "https://office.example.org/Morozova-and-Petrov-declaration";
  const day = "2026-12-02", published = day + "T12:10:00Z";
  const seed = { ...readPage("<article><h1>Заявление Морозовой и Петрова</h1><p>О встрече написали польские издания.</p></article>", root, {url:root}), published };
  const checked: string[] = [];
  const result = await trace({ ...input, task: root, window: { from: day, through: day } }, async () => {}, {
    ...adapters, eventModel: async () => ({ queries: ["Elena Morozova and Ivan Petrov declaration"] }),
    publisherSearch: async (markets, names, date) => {
      equal([markets, names, date], [["pl"], "Morozova Petrov", day]);
      checked.push(names); return [report, "https://journal.example.org/unrelated"];
    },
    openArticle: async c => {
      if (c.url === root) return seed;
      const text = c.url.endsWith("unrelated") ? "A new timetable was issued." : "Morozova and Petrov met.";
      return { ...seed, url: c.url, title: c.url === original ? "Morozova and Petrov declaration" : "New rules",
        text, excerpt: text, access: "readable", links: c.url === original ? [] :
          [{url:original,kind:"citation",label:"Office",evidence:"According to the office"}] };
    },
  });
  equal(checked, ["Morozova Petrov"]);
  equal(result.entries.map(e => e.url).sort(), [root, report, original].sort());
  ok(result.provenance?.edges.some(edge => edge.basis === "attribution"));
});
