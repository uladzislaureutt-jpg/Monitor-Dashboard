import type { PublicationSummary } from "./types";

export type StorySourceGroup = {
  key: string;
  source: string;
  lead: PublicationSummary;
  additional: PublicationSummary[];
};

/** Group by newsroom for display. Keep distinct articles and URLs accessible in an
 * expandable list: two agency dispatches may describe different aspects of a story. */
export function storyNewsroomKey(source: string): string {
  return (source || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[ıİ]/g, "i").toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function identityUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|yclid$|ref$)/i.test(key)) url.searchParams.delete(key);
    }
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    return url.toString().replace(/\/$/, "");
  } catch { return raw.trim(); }
}

export function groupStoryRelatedByNewsroom(
  publications: PublicationSummary[],
  representativeId: number,
): StorySourceGroup[] {
  const grouped = new Map<string, StorySourceGroup>();
  const seenItems = new Set<number>();
  const seenUrls = new Set<string>();
  for (const item of publications) {
    if (item.id === representativeId || seenItems.has(item.id)) continue;
    seenItems.add(item.id);
    const url = identityUrl(item.url || "");
    if (url && seenUrls.has(url)) continue;
    if (url) seenUrls.add(url);
    const key = storyNewsroomKey(item.source) || `unknown-source-${item.id}`;
    const existing = grouped.get(key);
    if (!existing) grouped.set(key, { key, source: item.source, lead: item, additional: [] });
    else existing.additional.push(item);
  }
  return [...grouped.values()];
}

/** Story prominence is primarily the number of independent newsrooms. */
export function distinctStoryNewsrooms(publications: Pick<PublicationSummary, "source">[]): number {
  return new Set(publications.map(item => storyNewsroomKey(item.source)).filter(Boolean)).size;
}
