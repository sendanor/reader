import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../dist/server/index.js";
import { parseFeed } from "../src/feed.js";

const rss = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
  <title>Uutisia &amp; julkaisuja</title><item><guid>a</guid><title>Pääuutinen &amp; tiedote</title>
  <link>https://news.example.org/artikkeli</link><pubDate>Thu, 03 Dec 2026 10:00:00 GMT</pubDate>
  <content:encoded><![CDATA[<p>Alkuperäinen &auml;teksti</p><p>Toinen kappale</p>]]></content:encoded></item>
</channel></rss>`;

test("RSS and Atom preserve source identity, alternate links, dates and readable text", () => {
  const result = parseFeed(rss, "https://news.example.org/rss");
  assert.equal(result.title, "Uutisia & julkaisuja");
  assert.deepEqual(result.items[0], {
    key: "a", url: "https://news.example.org/artikkeli", title: "Pääuutinen & tiedote",
    published: "2026-12-03T10:00:00.000Z", sourceText: "Alkuperäinen äteksti\nToinen kappale",
  });
  const resultAtom = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom" xml:base="/uutiset/">
    <title>Toimitus</title><entry><id>urn:one</id><title>Uusi</title>
    <link rel="self" href="one.xml"/><link href="one.html"/><updated>2026-12-03T10:00:00Z</updated>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Ensimmäinen</p><p>Toinen</p></div></content>
    </entry></feed>`, "https://news.example.org/atom");
  assert.equal(resultAtom.items[0].url, "https://news.example.org/uutiset/one.html");
  assert.equal(resultAtom.items[0].sourceText, "Ensimmäinen\nToinen");
  assert.throws(() => parseFeed("<!DOCTYPE rss><rss/>", "https://news.example.org"), /DTD/);
});

function database() {
  const engine = new DatabaseSync(":memory:");
  engine.exec(readFileSync(new URL("../drizzle/0000_archive.sql", import.meta.url), "utf8"));
  return {
    prepare(sql) {
      const statement = engine.prepare(sql);
      return {
        bind(...args) {
          return {
            first: async () => statement.get(...args) ?? null,
            all: async () => ({ results: statement.all(...args) }),
            run: async () => ({ meta: statement.run(...args) }),
          };
        },
        all: async () => ({ results: statement.all() }),
      };
    },
    batch: queries => Promise.all(queries.map(query => query.run())),
  };
}

test("worker imports a feed, searches Finnish terms, and preserves MCP summaries across refreshes", async context => {
  let payload = rss;
  let activeEtag = '"one"';
  let wasNotModified = false;
  context.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "cloudflare-dns.com") {
      return Response.json({ Status: 0, Answer: url.searchParams.get("type") === "A" ? [{ type: 1, data: "93.184.215.14" }] : [] });
    }
    assert.equal(url.href, "https://news.example.org/feed");
    if (options.headers["If-None-Match"] === activeEtag) {
      wasNotModified = true;
      return new Response(null, { status: 304 });
    }
    return new Response(payload, { headers: { etag: activeEtag } });
  });
  const env = { DB: database() };
  const request = async (path, body) => worker.fetch(new Request("https://archive.example.org" + path,
    body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env);
  const post = async (path, body) => (await request(path, body)).json();
  const rpc = (method, params) => post("/mcp", { jsonrpc: "2.0", id: 1, method, params });
  const tool = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;
  assert.equal((await request("/")).status, 200);
  assert.match(await (await request("/client.js")).text(), /loadArticles/);
  assert.equal((await rpc("tools/list")).result.tools.length, 7);
  const added = await tool("add_feed", { url: "https://news.example.org/feed" });
  assert.equal(added.structuredContent.created, true);
  assert.equal((await tool("add_feed", { url: "https://news.example.org/feed#x" })).structuredContent.created, false);
  assert.equal((await tool("add_feed", { url: "https://127.0.0.1/feed" })).isError, true);
  const batch = await post("/api/refresh", { after: 0 });
  assert.equal(batch.processed[0].entries, 1);
  assert.equal(batch.next_after, null);

  const search = await tool("search_articles", { query: "PÄÄUUTINEN" });
  const saved = search.structuredContent.articles[0];
  assert.equal(saved.title, "Pääuutinen & tiedote");
  assert.equal(saved.summary, null);
  const result = await tool("save_article_summary", {
    article_id: saved.id, summary: "Agentin yhteenveto sisältää 100% tekstiä.", expected_revision: 0,
  });
  assert.equal(result.structuredContent.article.summary_revision, 1);
  assert.equal((await tool("save_article_summary", {
    article_id: saved.id, summary: "Vanhentunut päivitys", expected_revision: 0,
  })).isError, true);
  assert.equal((await tool("search_articles", { query: "100%" })).structuredContent.articles.length, 1);
  assert.equal((await tool("search_articles", { query: "100_" })).structuredContent.articles.length, 0);
  assert.equal((await post("/api/refresh", { after: 0 })).processed[0].status, "unchanged");
  assert.equal(wasNotModified, true);

  activeEtag = '"two"';
  payload = rss.replace("Pääuutinen", "Päivitetty uutinen");
  assert.equal((await post("/api/refresh", { after: 0 })).processed[0].status, "ok");
  const detailed = await (await request("/api/articles/" + saved.id)).json();
  assert.equal(detailed.article.title, "Päivitetty uutinen & tiedote");
  assert.equal(detailed.article.summary, "Agentin yhteenveto sisältää 100% tekstiä.");
  assert.equal((await tool("search_articles", {})).structuredContent.articles.length, 1);
  await tool("set_feed_enabled", { feed_id: saved.feed_id, enabled: false });
  assert.equal((await post("/api/refresh", { after: 0 })).processed.length, 0);
  assert.equal((await tool("list_feeds", {})).structuredContent.feeds[0].article_count, 1);
});
