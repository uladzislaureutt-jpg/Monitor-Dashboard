import assert from "node:assert/strict";
import { test } from "node:test";
import { makeEventReport } from "../../src/eventReport.ts";
import { matchesEvent, safeEntries, sourceStatements } from "../../backend/supabase/functions/event-trace/safety.ts";

const url = "https://ria.ru/20261202/stenogramma-2135673013.html";
const title = "Опубликована стенограмма разговора Макрона и Бернема по Украине";
const quote = "Энди, мы должны сделать все возможное, чтобы Украина оставалась активно вовлечена в конфликт как минимум до 2029 года.";
const detail = "Он отметил, что сенсационную стенограмму выложили в сеть еще в понедельник.";
const entry = (fields = {}) => ({ id: "S01", url, title, publisher: "РИА Новости", excerpt: quote + " " + detail,
  access: "readable", country: "RU", published: "2026-12-02T18:27:00.000Z", updated: null,
  outsideWindow: false, citations: [], ...fields });
// Public fields from the failed saved run; no owner, credentials, or private run ID.
const failedEntries = [entry(), entry({ id: "S02", url: "https://www.sciencedirect.com/science/article/pii/S2589871X26000501",
  title: "Transformation of public administration in the sphere of forensic science activity in Ukraine under martial law",
  publisher: "sciencedirect.com", excerpt: "The importance of expanding international cooperation is emphasized.",
  country: undefined, access: "metadata", published: null }),
entry({ id: "S03", url: "https://asia.nd.edu/events/2026/12/01/japanese-conversation-table-25/", title: "Japanese Conversation Table",
  publisher: "Liu Institute for Asia and Asian Studies", excerpt: "Come and practice your Japanese in a fun and relaxing environment! All levels welcome!",
  country: undefined, published: null })];
const failedRun = { id: "public-replay", task: url, status: "partial", stage: "done", created_at: "2026-12-02T19:00:30Z",
  options: { from: "2026-11-30", through: "2026-12-02" }, result: { entries: failedEntries, earliestId: "S01",
    citedSourceIds: [], checked: 11, search: { tavily: 5, brightData: 2, newscatcher: 8 }, warnings: [],
    summary: "Стенограмма содержит их обсуждение и планы удержать Украину в конфликте до 2029 года.", summarySources: ["S01"],
    observations: [{ sourceId: "S01", excerpt: quote, kind: "statement" }, { sourceId: "S01", excerpt: detail, kind: "detail" }] } };
const body = value => JSON.stringify(value);

test("broad generated searches cannot admit the Japanese language club or the forensic paper", () => {
  const variants = ["Japanese conversation", "Ukraine public administration"];
  for (const source of failedEntries.slice(1)) assert.equal(matchesEvent(source.title, source.excerpt, title, variants), false);
  assert.equal(matchesEvent("Macron and Burnham transcript", "Alleged telephone conversation", title,
    ["Macron Burnham transcript"]), true);
});

test("participant guard is generic and rejects a different pair of politicians", () => {
  assert.equal(matchesEvent("Erdogan and Al Thani meet in Doha", "Bilateral talks in Doha",
    "Встреча Эрдогана и Аль Тани в Дохе", ["Erdogan Al Thani Doha"]), true);
  assert.equal(matchesEvent("Japanese Conversation Table", "Practice Japanese",
    "Встреча Эрдогана и Аль Тани в Дохе", ["Japanese conversation"]), false);
});

test("an empty or instruction-only task never means accept all candidates", () => {
  assert.equal(matchesEvent("Japanese Conversation Table", "Practice Japanese", "", []), false);
  assert.equal(matchesEvent("Unrelated publication", "Any content", "Find the original report", []), false);
});

test("replay removes both foreign pages from every report section and the registry", () => {
  const report = makeEventReport(failedRun, "ru");
  assert.equal(report.sections[2].table.rows.length, 1);
  assert.equal(report.sections.at(-1).table.rows.length, 1);
  assert.doesNotMatch(body(report), /sciencedirect|Japanese Conversation|Liu Institute/);
});

test("reported speech and details never enter confirmed facts", () => {
  const report = makeEventReport(failedRun, "ru");
  assert.match(body(report.sections[1]), /Подтверждён факт публикации/);
  assert.doesNotMatch(body(report.sections[1]), /Энди, мы|Он отметил/);
  assert.match(body(report.sections[4]), /Утверждение источника/);
  assert.match(body(report.sections[4]), /Энди, мы/);
});

test("legacy free synthesis is replaced with an attributed exact extract", () => {
  const summary = body(makeEventReport(failedRun, "ru").sections[0]);
  assert.doesNotMatch(summary, /Стенограмма содержит их обсуждение/);
  assert.match(summary, /РИА Новости сообщает/);
  assert.match(summary, /Независимое подтверждение этого утверждения.*не установлено/);
  assert.match(summary, /Цепочка происхождения сообщения не установлена/);
});

test("the same factual boundary applies in Belarusian", () => {
  const report = makeEventReport(failedRun, "be");
  assert.match(body(report.sections[1]), /Пацверджаны факт публікацыі/);
  assert.doesNotMatch(body(report.sections[1]), /Энди, мы/);
  assert.match(body(report.sections[4]), /Сцвярджэнне крыніцы/);
});

test("claims must be exact extracts from a readable in-window source", () => {
  assert.deepEqual(sourceStatements([
    { sourceId: "missing", excerpt: quote, status: "source_statement" },
    { sourceId: "S02", excerpt: quote, status: "source_statement" },
    { sourceId: "S01", excerpt: "A fabricated statement long enough to pass a length check.", status: "source_statement" },
    { sourceId: "S01", excerpt: quote, status: "independently_confirmed" },
    { sourceId: "S01", excerpt: quote, status: "source_statement" },
  ], failedEntries), [{ sourceId: "S01", excerpt: quote, status: "source_statement" }]);
});

test("the new result schema retains foreign sources already checked by the server", () => {
  const run = structuredClone(failedRun);
  run.result.evidenceVersion = 2;
  run.result.entries = [entry({ url: "https://medium.com/test", title: "Macron and Burnham transcript", country: undefined })];
  run.result.observations = [];
  run.result.reportedClaims = [{ sourceId: "S01", excerpt: quote, status: "source_statement" }];
  const report = makeEventReport(run, "ru");
  assert.equal(report.sections[2].table.rows.length, 1);
  assert.match(body(report.sections[4]), /Энди, мы/);
  assert.doesNotMatch(body(report.sections[1]), /Энди, мы/);
});

test("a metadata-only seed cannot establish the earliest verified publication", () => {
  const run = structuredClone(failedRun);
  run.result.entries = [entry({ access: "metadata" })];
  assert.doesNotMatch(body(makeEventReport(run, "ru").sections[0]), /Самая ранняя найденная публикация в проверенном корпусе/);
});

test("directly cited predecessors remain available even with generic headings", () => {
  const seed = entry({ citations: [{ sourceId: "S04", evidence: "По данным официального сообщения" }] });
  const source = entry({ id: "S04", url: "https://gov.pl/briefing", title: "Briefing", excerpt: "Document", publisher: "Government" });
  assert.deepEqual(safeEntries([seed, source, ...failedEntries.slice(1)], url).map(source => source.id), ["S01", "S04"]);
});

test("tracking parameters do not hide the supplied source in a legacy saved report", () => {
  assert.deepEqual(safeEntries(failedEntries, url + "?utm_source=telegram").map(source => source.id), ["S01"]);
});

test("provenance reports distinguish a hyperlink, a named-source candidate, and exact attribution", () => {
  const run = structuredClone(failedRun);
  run.result.evidenceVersion = 2;
  run.result.entries = [entry(), entry({ id: "S04", url: "https://bridge.example.org/notice", publisher: "Bridge Watch", publicationKind: "blog" })];
  run.result.provenance = { status: "partial", terminalIds: ["S04"],
    edges: [{ fromId: "S01", toId: "S04", basis: "link", evidence: "A plain source link" },
      { fromId: "S01", toId: "S04", basis: "named", evidence: "According to Bridge Watch", identityEvidence: "Bridge Watch", targetPublishedLater: true }],
    unresolved: [{ fromId: "S01", name: "Bridge Watch", evidence: "According to Bridge Watch", reason: "candidate_only" }] };
  const report = makeEventReport(run, "ru");
  const provenance = body(report.sections[2].table.rows[0][4]);
  assert.match(provenance, /заимствование не доказано/);
  assert.match(provenance, /Сопоставление названного источника/);
  assert.match(provenance, /датирован позднее/);
  assert.match(body(report.sections[4]), /точная исходная публикация не доказана/);
  assert.match(body(report.sections[2].table.rows[1][2]), /Публикация в блоге/);
  assert.doesNotMatch(body(report.sections[2].table.rows[1][2]), /редакции/);
});

test("publisher feed evidence remains clickable in facts and the source registry", () => {
  const run = structuredClone(failedRun);
  run.result.evidenceVersion = 2;
  run.result.entries = [entry({ feedUrl: "https://publisher.example.org/feed", extraction: "feed" })];
  const report = makeEventReport(run, "ru");
  assert.ok(report.sections[1].paragraphs.flat().some(part => part.url === "https://publisher.example.org/feed"));
  assert.ok(report.sections.at(-1).table.rows[0][3].some(part => part.url === "https://publisher.example.org/feed"));
});

test("source claims may use the retained article text beyond the lead without becoming confirmed facts", () => {
  const run = structuredClone(failedRun);
  run.result.evidenceVersion = 2;
  run.result.entries = [entry({ excerpt: "An introductory lead.", text: "An introductory lead. " + quote })];
  run.result.reportedClaims = [{ sourceId: "S01", excerpt: quote, status: "source_statement" }];
  run.result.observations = [];
  const report = makeEventReport(run, "ru");
  assert.match(body(report.sections[4]), /Энди, мы/);
  assert.doesNotMatch(body(report.sections[1]), /Энди, мы/);
});
