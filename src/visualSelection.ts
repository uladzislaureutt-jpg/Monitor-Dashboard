import type { PublicationSummary } from "./types";

/** Normalize only known image transformations, keeping distinct asset identifiers. */
export function visualImageKey(value: string): string {
  try {
    const url = new URL(value, "https://monitor.invalid");
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    let path = url.pathname;
    if (host === "ichef.bbci.co.uk" || host.endsWith(".bbci.co.uk")) {
      path = path.replace(/\/(news|images|ace\/standard)\/\d+\//i, "/$1/size/")
        .replace(/\/(branded_news|cpsprodpb)\//i, "/asset/")
        .replace(/\.jpe?g\.webp$/i, ".jpg");
      // BBC's live UUID is stable across image sizes and crop routes.
      const uuid = path.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
      if (uuid) return "bbc:" + uuid[1].toLowerCase();
    }
    if (host === "images.euronews.com") path = path.replace(/\/\d+x\d+_/i, "/size_");
    if (host === "english-kyodo.ismcdn.jp") path = path.replace(/\/\d+x\//i, "/size/");
    for (const name of Array.from(url.searchParams.keys())) {
      if (/^(w|h|width|height|resize|fit|crop|quality|q|format|auto|dpr|utm_.+)$/i.test(name)) url.searchParams.delete(name);
    }
    url.searchParams.sort();
    return host + path + url.search;
  } catch { return value; }
}

export function chooseVisuals(items: PublicationSummary[], limit: number, diverse: boolean): PublicationSummary[] {
  const seenImages = new Set<string>(), seenTitles = new Set<string>(), seenDocs = new Set<string>();
  const unique: PublicationSummary[] = [];
  for (const item of items) {
    if (!item.previewImageUrl) continue;
    const image = visualImageKey(item.previewImageUrl);
    const title = item.title.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (seenImages.has(image) || seenDocs.has(item.documentUid) || (title && seenTitles.has(title))) continue;
    seenImages.add(image); seenDocs.add(item.documentUid); if (title) seenTitles.add(title);
    unique.push(item);
  }
  if (!diverse) return unique.slice(0, limit);
  // One image per newsroom before a second image from the same newsroom.
  const buckets = new Map<string, PublicationSummary[]>();
  for (const item of unique) {
    const source = item.source.trim().toLocaleLowerCase();
    const bucket = buckets.get(source) ?? [];
    bucket.push(item); buckets.set(source, bucket);
  }
  const result: PublicationSummary[] = [];
  while (result.length < limit) {
    let added = false;
    for (const bucket of buckets.values()) {
      const item = bucket.shift();
      if (item) { result.push(item); added = true; }
      if (result.length === limit) break;
    }
    if (!added) break;
  }
  return result;
}
