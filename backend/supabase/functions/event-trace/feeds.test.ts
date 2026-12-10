import { publisherFeeds, readPublisherFeed } from "./feeds.ts";
import { openArticle } from "./providers.ts";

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

for (const noReply of [false, true]) Deno.test("the exact publisher feed survives " + (noReply ? "a dropped article connection" : "an HTTP denial"), async () => {
  const target = "https://medium.com/@another-author/warehouse-transcript-123456abcdef";
  const xml = rss(item(target));
  const saved = { resolveDns: Deno.resolveDns, connect: Deno.connect, startTls: Deno.startTls };
  const requests: string[] = [];
  let count = 0;
  try {
    Deno.resolveDns = (async (_host: string, type: string) => type === "A" ? ["8.8.8.8"] : []) as typeof Deno.resolveDns;
    Deno.connect = (async () => {
      const first = count++ === 0;
      const body = first ? "" : xml;
      const wire = new TextEncoder().encode(`HTTP/1.1 ${first ? "403 Forbidden" : "200 OK"}\r\nContent-Type: ${first ? "text/html" : "application/rss+xml"}\r\nContent-Length: ${new TextEncoder().encode(body).length}\r\n\r\n${body}`);
      let offset = 0;
      return {
        read: async (buffer: Uint8Array) => { if (first && noReply) throw Error("connection reset"); if (offset >= wire.length) return null; const size = Math.min(buffer.length, wire.length - offset); buffer.set(wire.subarray(offset, offset + size)); offset += size; return size; },
        write: async (buffer: Uint8Array) => { requests.push(new TextDecoder().decode(buffer)); return buffer.length; },
        close() {}, handshake: async () => ({}),
      } as unknown as Deno.TcpConn;
    }) as unknown as typeof Deno.connect;
    Deno.startTls = (async connection => connection as unknown as Deno.TlsConn) as typeof Deno.startTls;
    const page = await openArticle({ url: target }, Date.now() + 30000);
    equal(page.extraction, "feed");
    equal(page.published, "2026-12-02T12:15:42.000Z");
    equal(page.feedUrl, "https://medium.com/feed/@another-author");
    equal(requests.length, 2);
    ok(requests[1].includes("GET /feed/@another-author"));
    ok(requests[1].includes("application/rss+xml"));
  } finally { Object.assign(Deno, saved); }
});
