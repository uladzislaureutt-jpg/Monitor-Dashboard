import { matchesEvent, topicStems, translatedAnchors } from "./safety.ts";
import { plain } from "./core.ts";
import type { NewsSearch } from "./newscatcher.ts";

export type CoverageQuery = { query: string; language: string };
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

