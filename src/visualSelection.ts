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

export function isPublisherPlaceholder(value: string): boolean {
  let decoded = value.toLowerCase();
  try { decoded=decodeURIComponent(decoded); } catch { /* malformed URI */ }
  return /(?:the-ap-default-image|ap-default-image|apnews-logo|default[-_]?social|social[-_]?default|no[-_]?image|placeholder|site[-_]?logo)/i.test(decoded);
}

export function chooseVisuals(items: PublicationSummary[], limit: number, diverse: boolean): PublicationSummary[] {
  const seenImages = new Set<string>(), seenTitles = new Set<string>(), seenDocs = new Set<string>();
  const unique: PublicationSummary[] = [];
  for (const item of items) {
    if (!item.previewImageUrl || isPublisherPlaceholder(item.previewImageUrl)) continue;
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
  const events = new Set<string>();
  const eventKey = (item:PublicationSummary) => (item.eventObject || item.title).toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  for (const bucket of buckets.values()) {
    const i=bucket.findIndex(item=>item.eventObject && !events.has(eventKey(item)));
    if(i>=0) { const item=bucket.splice(i,1)[0]; result.push(item);events.add(eventKey(item)); }
    if(result.length===limit) return result;
  }
  for (const bucket of buckets.values()) {
    if(result.some(item=>item.source.toLocaleLowerCase()===bucket[0]?.source.toLocaleLowerCase())) continue;
    const i=bucket.findIndex(item=>!events.has(eventKey(item)));
    if(i>=0){const item=bucket.splice(i,1)[0];result.push(item);events.add(eventKey(item));}
    if(result.length===limit) return result;
  }
  while (result.length < limit) {
    let added = false;
    for (const bucket of buckets.values()) {
      const i = bucket.findIndex(item=>!events.has(eventKey(item)));
      const item = i>=0 ? bucket.splice(i,1)[0] : undefined;
      if (item) { result.push(item); events.add(eventKey(item)); added = true; }
      if (result.length === limit) break;
    }
    if (!added) break;
  }
  return result;
}
