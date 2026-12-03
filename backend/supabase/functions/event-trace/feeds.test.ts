import { publisherFeeds, readPublisherFeed } from "./feeds.ts";

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function ok(value: unknown) { if (!value) throw new Error("Assertion failed"); }
const url = "https://journal.example.org/story";
const feed = "https://journal.example.org/feed";
const item = (link: string, date = "Wed, 02 Dec 2026 12:15:42 GMT") => `<item><title>Warehouse evacuation notice</title><link>${link}</link><pubDate>${date}</pubDate><dc:creator>Nadia Volkova</dc:creator><content:encoded><![CDATA[<p>According to Harbor Service, the warehouse was evacuated after a fire.</p><p>See <a href="https://agency.example.org/original">the original notice</a>.</p>]]></content:encoded></item>`;
const rss = (entries: string) => `<rss xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Journal</title>${entries}</channel></rss>`;

Deno.test("declared publisher feeds are discovered without source-specific registries", () => {
  equal(publisherFeeds('<link rel="alternate" type="application/rss+xml" href="/feed"><link rel="alternate" type="application/rss+xml" href="http://127.0.0.1/private">', url), [feed]);
  equal(publisherFeeds("", "https://medium.com/@another-author/a-different-story-123456abcdef"), ["https://medium.com/feed/@another-author"]);
});

Deno.test("a feed record must identify the requested publication and retains author, links and exact time", () => {
  const page = readPublisherFeed(rss(item("https://journal.example.org/another") + item(url)), feed, { url });
  equal(page?.published, "2026-12-02T12:15:42.000Z");
  equal(page?.authors, ["Nadia Volkova"]);
  equal(page?.feedUrl, feed);
  equal(page?.extraction, "feed");
  ok(page?.links.some(link => link.url === "https://agency.example.org/original"));
  equal(readPublisherFeed(rss(item("https://journal.example.org/another")), feed, { url }), null);
});

Deno.test("RSS tracking does not confuse the article identity, but meaningful query identifiers remain distinct", () => {
  ok(readPublisherFeed(rss(item(url + "?source=rss-author")), feed, { url }));
  equal(readPublisherFeed(rss(item(url + "?id=other")), feed, { url: url + "?id=wanted" }), null);
});

Deno.test("an unzoned feed timestamp is left unconfirmed and descriptions remain leads", () => {
  equal(readPublisherFeed(rss(item(url, "02 Dec 2026 12:15:42")), feed, { url })?.published, null);
  const summary = `<rss><channel><item><title>Summary</title><link>${url}</link><description>${"A short publisher summary. ".repeat(20)}</description></item></channel></rss>`;
  equal(readPublisherFeed(summary, feed, { url })?.access, "lead");
});

Deno.test("Atom records preserve their XHTML source link", () => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Publisher</title><entry><title>Notice</title><link href="${url}"/><published>2026-12-02T12:15:42Z</published><author><name>Nadia Volkova</name></author><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>According to <a href="https://agency.example.org/original">Harbor Service</a>, the warehouse was evacuated.</p></div></content></entry></feed>`;
  const page = readPublisherFeed(atom, feed, { url });
  equal(page?.published, "2026-12-02T12:15:42.000Z");
  ok(page?.links.some(link => link.url === "https://agency.example.org/original"));
});
