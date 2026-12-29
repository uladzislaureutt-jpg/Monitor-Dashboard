import { matchesEvent, topicStems, translatedAnchors } from "./safety.ts";
import { plain } from "./core.ts";
import type { Page, Window } from "./core.ts";
import type { NewsSearch } from "./newscatcher.ts";

export type CoverageQuery = { query: string; language: string };

const markets = [
  { code: "de", adjective: /^(?:немецк|нямецк|german)/iu, transcript: "Gesprächsprotokoll" },
  { code: "fr", adjective: /^(?:француз|француск|french)/iu, transcript: "transcription conversation" },
  { code: "pl", adjective: /^(?:польск|polish)/iu, transcript: "transkrypcja rozmowy" },
  { code: "it", adjective: /^(?:итальянск|італьянск|italian)/iu, transcript: "trascrizione conversazione" },
  { code: "es", adjective: /^(?:испанск|іспанск|spanish)/iu, transcript: "transcripción conversación" },
  { code: "gb", adjective: /^(?:британск|брытанск|british)/iu, transcript: "conversation transcript" },
  { code: "us", adjective: /^(?:американск|амерыканск|american)/iu, transcript: "conversation transcript" },
] as const;

export function earlyMarkets(pages: Iterable<Page>, window: Window, includeSameDay = false) {
  if (!window.from || !window.through) return null;
  for (const page of pages) {
    if (page.access === "metadata" || !page.published) continue;
    const text = (page.text || page.excerpt).slice(0, 16000);
    const day = page.published.length === 10 ? page.published :
      new Date(Date.parse(page.published) + 3 * 3600000).toISOString().slice(0, 10);
    const priorDay = new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10);
    if (priorDay < window.from && !includeSameDay) continue;
    const selected = new Set<typeof markets[number]>();
    for (const mention of text.matchAll(/(?:сайт[а-яёіў]*|издани[а-яё]*|выданн[а-яёіў]*|газет[а-яёіў]*|редакци[а-яё]*|СМИ|СМІ|media\b|outlets?\b|newspapers?\b|websites?\b)/giu)) {
      const prefix = text.slice(Math.max(0, mention.index - 110), mention.index);
      const words = prefix.match(/[\p{L}]+/gu) || [];
      for (const word of words.reverse()) {
        if (/^(?:и|і|а|or|and|the)$/iu.test(word)) continue;
        const market = markets.find(item => item.adjective.test(word));
        if (!market) break;
        selected.add(market);
      }
    }
    if (selected.size) return { day, markets: [...selected].slice(0, 2), dates: { from: window.from, through: priorDay < window.through ? priorDay : window.through },
      transcript: /стенограмм|стэнаграм|расшифровк.{0,25}(?:бесед|разговор)|transcript/iu.test(page.title + " " + text) };
  }
  return null;
}
export function coverageQueries(base: string, variants: string[], proposal: unknown): CoverageQuery[] {
  const rows = Array.isArray(proposal) ? proposal.slice(0, 6) : [];
  const result: CoverageQuery[] = [];
  for (const row of rows) {
    const query = plain(row?.query, 300), language = plain(row?.language, 8).toLowerCase();
    if (!/^[a-z]{2,3}(?:-[a-z]{2})?$/.test(language) || !(matchesEvent(query, "", base, variants) || translatedAnchors(query, base))) continue;
    if (!result.some(item => item.query === query)) result.push({ query, language });
  }
  const distinct: CoverageQuery[] = [], extra: CoverageQuery[] = [];
  const used = new Set<string>();
  for (const row of result) { (used.has(row.language) ? extra : distinct).push(row); used.add(row.language); }
  return [...distinct, ...extra].slice(0, 3);
}

export function refineNews(focus: NewsSearch, topic: string): NewsSearch | null {
  const existing = new Set(focus.groups.flat().flatMap(topicStems));
  const common = /^(?:опубликован|разговор|последн|сегодня|котор|какой|какие|международн|российск|сообщ|публикац|найди|проследи|восстанови|первоисточ|заявил|проверь|информац|освещен|president|published|report|statement|original|source|search|find|trace)/iu;
  const word = (topic.match(/\p{L}{5,}/gu) || []).find(value => !common.test(value) && topicStems(value).some(stem => !existing.has(stem)));
  if (!word) return null;
  return { ...focus, groups: [...focus.groups, [word]], query: `${focus.query} AND ("${word}")` };
}

export function splitNews(focus: NewsSearch): [NewsSearch, NewsSearch] | null {
  const from = Date.parse(focus.from), through = Date.parse(focus.through);
  if (!Number.isFinite(from) || !Number.isFinite(through) || through - from <= 12 * 3600_000) return null;
  const middle = Math.floor((from + through) / 2);
  return [{ ...focus, through: new Date(middle).toISOString() }, { ...focus, from: new Date(middle + 1).toISOString() }];
}
