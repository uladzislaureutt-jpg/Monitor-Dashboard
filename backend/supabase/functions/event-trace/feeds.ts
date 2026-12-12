import { downloadHtml } from "./transport.ts";
import { load } from "npm:cheerio@1.0.0-rc.12";
import { isPublicationUrl, type Window, plain, publicArticleUrl, publicationDate, readPage, type Candidate, type Page } from "./core.ts";

export function platformFeed(articleUrl: string) {
  const article = new URL(articleUrl);
  const author = article.hostname === "medium.com" ? article.pathname.match(/^\/@([\w.-]+)\//)?.[1] : null;
  return author ? "https://medium.com/feed/@" + author : null;
}

export function publisherFeeds(markup: string, articleUrl: string): string[] {
  const $ = load(markup.slice(0, 310000));
  const result = $("link[rel~=alternate]").toArray().flatMap(node => {
    const link = $(node);
    const url = /rss|atom|xml/i.test(link.attr("type") || "") ? publicArticleUrl(link.attr("href"), articleUrl) : null;
    return url ? [url] : [];
  });
  // Platform URL grammar, independent of author, event, language or publication date.
  const known = platformFeed(articleUrl);
  if (known) result.push(known);
  return [...new Set(result)].slice(0, 2);
}

function itemUrl(value: string, base: string) {
  const safe = publicArticleUrl(value, base);
  if (!safe) return null;
  const url = new URL(safe);
  for (const key of [...url.searchParams.keys()]) if (/^utm_/i.test(key) || (key === "source" && /^rss-/i.test(url.searchParams.get(key) || ""))) url.searchParams.delete(key);
  return url.href.replace(/\/$/, "");
}

function feedDate(value: string): string | null {
  const iso = publicationDate(value);
  if (iso) return iso;
  // RFC 822 RSS timestamps require an explicit zone; local time is never guessed.
  if (!/^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s*)?\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}(?::\d{2})?\s+(?:GMT|UTC|[+-]\d{4})$/i.test(value.trim())) return null;
  const date = Date.parse(value);
  return Number.isFinite(date) ? new Date(date).toISOString() : null;
}

export function readPublisherFeed(xml: string, feedUrl: string, candidate: Candidate): Page | null {
  const $ = load(xml.slice(0, 600000), { xmlMode: true });
  const wanted = itemUrl(candidate.url, candidate.url);
  const item = $("item,entry").toArray().map(node => $(node)).find(node => {
    const links = node.find("link").toArray().map(link => $(link).attr("href") || $(link).text());
    return links.some(link => itemUrl(link.trim(), feedUrl) === wanted);
  });
  if (!item) return null;
  const title = plain(item.find("title").first().text(), 420);
  const author = plain(item.find("dc\\:creator,author name,author").first().text(), 100);
  const content = item.find("content\\:encoded,content").first();
  const markup = content.length ? content.attr("type") === "xhtml" ? content.html() || "" : content.text() : item.find("description,summary").first().text();
  const document = load("<html><head></head><body><article><h1></h1><section></section></article></body></html>");
  document("h1").text(title);
  document("section").html(markup);
  const page = readPage(document.html(), candidate.url, candidate);
  const published = feedDate(item.find("pubDate,published").first().text());
  const updated = feedDate(item.find("atom\\:updated,updated").first().text());
  return { ...page, title: title || page.title, authors: author ? [author] : [],
    publisher: plain($("channel > title,feed > title").first().text(), 90) || page.publisher,
    published, updated, publicationEvidence: published ? "RSS/Atom издателя" : undefined,
    updateEvidence: updated ? "RSS/Atom издателя" : undefined,
    extraction: "feed", feedUrl, access: !content.length && page.access === "readable" ? "lead" : page.access };
}

// These publishers expose a public keyword RSS index. A result is a discovery
// hint only. Neither the feed text nor its timestamp substitutes for the article.
const keywordHosts = new Map([
  ["pl", "wolnemedia.net"], ["fr", "www.les-crises.fr"], ["de", "www.nachdenkseiten.de"],
]);

export async function publisherSearch(markets: string[], names: string, domesticDay: string | null,
    window: Window, relevant: (title: string) => boolean, deadline: number,
    read = async (url: URL, feed: boolean) => {
      const signal = AbortSignal.timeout(Math.max(1, Math.min(6200, deadline - Date.now() - 3000)));
      const reply = await downloadHtml(url, signal, { phase: "dns" }, feed ? "feed" : "html");
      return reply?.status === 200 ? reply.html : "";
    }): Promise<string[]> {
  const indexes = [...new Set(markets)].slice(0, 2).flatMap(code => {
    const host = keywordHosts.get(code);
    return host ? [{ url: new URL("https://" + host + "/?" + new URLSearchParams({ s: names, feed: "rss2" })), feed: true }] : [];
  });
  if (domesticDay && /^\d{4}-\d\d-\d\d$/.test(domesticDay)) {
    indexes.push({ url: new URL("https://www.kommersant.ru/archive/news/day/" + domesticDay), feed: false });
  }
  const results = await Promise.all(indexes.map(async ({ url, feed }) => {
    try {
      const body = (await read(url, feed)).slice(0, 600000);
      if (!body) return [];
      const $ = feed ? load(body, { xmlMode: true }) : load((body.match(/<article\s[^>]{1,4096}>/gi) || []).join("</article>"));
      for (const node of $(feed ? "item" : "article[data-article-url]").toArray().slice(0, 400)) {
        const row = $(node);
        if (feed) {
          const date = feedDate(row.find("pubDate").first().text());
          if (!date) continue;
          const day = new Date(Date.parse(date) + 10800000).toISOString().slice(0, 10);
          if ((window.from && day < window.from) || (window.through && day > window.through)) continue;
        } else if (!relevant(plain(row.attr("data-article-title"), 400))) continue;
        const link = itemUrl(feed ? row.find("link").first().text().trim() : row.attr("data-article-url") || "", url.href);
        if (link && new URL(link).origin === url.origin && isPublicationUrl(link)) return [link];
      }
    } catch { /* One unavailable publisher must not discard the others. */ }
    return [];
  }));
  return [...new Set(results.flat())];
}
