import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../dist/server/index.js";
import { syncReader } from "../scripts/sync-reader.mjs";
import { parseFeed } from "../src/feed.js";

const rss = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
  <title>News &amp; releases</title><item><guid>a</guid><title>Café news &amp; announcement</title>
  <link>https://news.example.org/article</link><pubDate>Thu, 03 Dec 2026 10:00:00 GMT</pubDate>
  <content:encoded><![CDATA[<p>Original caf&eacute; text</p><p>Second paragraph</p>]]></content:encoded></item>
</channel></rss>`;

test("RSS and Atom preserve source identity, alternate links, dates and readable text", () => {
  const result = parseFeed(rss, "https://news.example.org/rss");
  assert.equal(result.title, "News & releases");
  assert.deepEqual(result.items[0], {
    key: "a", url: "https://news.example.org/article", title: "Café news & announcement",
    published: "2026-12-03T10:00:00.000Z", sourceText: "Original café text\nSecond paragraph",
  });
  const resultAtom = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom" xml:base="/news/">
    <title>Newsroom</title><entry><id>urn:one</id><title>New</title>
    <link rel="self" href="one.xml"/><link href="one.html"/><updated>2026-12-03T10:00:00Z</updated>
    <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>First</p><p>Second</p></div></content>
    </entry></feed>`, "https://news.example.org/atom");
  assert.equal(resultAtom.items[0].url, "https://news.example.org/news/one.html");
  assert.equal(resultAtom.items[0].sourceText, "First\nSecond");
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

test("worker imports a feed, matches accented search terms case-insensitively, and preserves MCP summaries across refreshes", async context => {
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
    body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json", "oai-authenticated-user-id": "test-reader" }, body: JSON.stringify(body) }), env);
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

  const search = await tool("search_articles", { query: "CAFÉ" });
  const saved = search.structuredContent.articles[0];
  assert.equal(saved.title, "Café news & announcement");
  assert.equal(saved.summary, null);
  const result = await tool("save_article_summary", {
    article_id: saved.id, summary: "The summary contains 100% text.", expected_revision: 0,
  });
  assert.equal(result.structuredContent.article.summary_revision, 1);
  assert.equal((await tool("save_article_summary", {
    article_id: saved.id, summary: "Stale update", expected_revision: 0,
  })).isError, true);
  assert.equal((await tool("search_articles", { query: "100%" })).structuredContent.articles.length, 1);
  assert.equal((await tool("search_articles", { query: "100_" })).structuredContent.articles.length, 0);
  assert.equal((await post("/api/refresh", { after: 0 })).processed[0].status, "unchanged");
  assert.equal(wasNotModified, true);

  activeEtag = '"two"';
  payload = rss.replace("Café news", "Updated news");
  assert.equal((await post("/api/refresh", { after: 0 })).processed[0].status, "ok");
  const detailed = await (await request("/api/articles/" + saved.id)).json();
  assert.equal(detailed.article.title, "Updated news & announcement");
  assert.equal(detailed.article.summary, "The summary contains 100% text.");
  assert.equal((await tool("search_articles", {})).structuredContent.articles.length, 1);
  await tool("set_feed_enabled", { feed_id: saved.feed_id, enabled: false });
  assert.equal((await post("/api/refresh", { after: 0 })).processed.length, 0);
  assert.equal((await tool("list_feeds", {})).structuredContent.feeds[0].article_count, 1);
});

test("write access is per instance and summaries are writable only through MCP", async () => {
  for (const [mode, user, writable] of [
    [undefined, "", false], ["invalid", "", false], ["authenticated", "reader-user", true], ["open", "", true],
  ]) {
    const env = { DB: database(), READER_WRITE_ACCESS: mode };
    const call = (path, body) => worker.fetch(new Request("https://archive.example.org" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "oai-authenticated-user-id": user },
      body: JSON.stringify(body),
    }), env);
    const rpc = async (method, params) => (await (await call("/mcp", { jsonrpc: "2.0", id: 1, method, params })).json()).result;
    const tool = (name, args = {}) => rpc("tools/call", { name, arguments: args });
    assert.equal((await rpc("initialize", {})).serverInfo.name, "reader");
    assert.equal((await (await call("/api/feeds")).json()).can_write, writable);
    assert.deepEqual((await tool("list_feeds")).structuredContent.feeds, []);
    assert.deepEqual((await tool("search_articles")).structuredContent.articles, []);
    assert.equal((await call("/api/summary", {})).status, 404);
    for (const path of ["/api/feeds", "/api/feeds/enabled", "/api/feeds/refresh", "/api/refresh"]) {
      const result = await call(path, {});
      if (!writable) assert.equal(result.status, 401);
      else assert.notEqual(result.status, 401);
    }
    const added = await tool("add_feed", { url: "https://news.example.org/feed" });
    if (writable) assert.equal(added.structuredContent.created, true);
    else {
      for (const name of ["add_feed", "set_feed_enabled", "refresh_feed", "save_article_summary"]) {
        const denied = await tool(name);
        assert.equal(denied.isError, true);
        assert.match(denied.content[0].text, /Sign in/);
      }
      assert.deepEqual((await tool("list_feeds")).structuredContent.feeds, []);
    }
  }
});

test("sync copies articles between independent Readers and updates the same record on retry", async () => {
  const source = { DB: database() };
  const target = { DB: database(), READER_WRITE_ACCESS: "mirror", READER_SYNC_TOKEN: "test-destination-token" };
  const config = { READER_SOURCE_URL: "https://source.example.org", READER_TARGET_URL: "https://target.example.org",
    READER_SOURCE_SERVICE_KEY: "test-source-key", READER_SYNC_TOKEN: target.READER_SYNC_TOKEN };
  await source.DB.prepare("INSERT INTO feeds (url, title, created_at) VALUES (?, ?, ?)")
    .bind("https://news.example.org/feed", "News", "2026-12-03T00:00:00Z").run();
  await source.DB.prepare(`INSERT INTO articles
    (id, feed_id, source_key, title, archived_at, source_text, source_search, summary, summary_revision)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?, 1)`).bind("article-a", "entry-a", "First", "2026-12-03T01:00:00Z",
    "Full article text", "full article text", "First summary").run();
  const send = async (url, options) => {
    const req = new Request(url, options);
    if (new URL(url).origin === config.READER_SOURCE_URL) {
      assert.equal(req.headers.get("oai-sites-authorization"), "Bearer test-source-key");
      assert.equal(req.headers.has("authorization"), false);
      return worker.fetch(req, source);
    }
    assert.equal(new URL(url).origin, config.READER_TARGET_URL);
    assert.equal(req.headers.has("oai-sites-authorization"), false);
    return worker.fetch(req, target);
  };

  const request = (path, body, headers = {}) => worker.fetch(new Request(config.READER_TARGET_URL + path, {
    method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  }), target);
  assert.equal((await request("/api/sync/article", {})).status, 401);
  assert.equal((await request("/api/sync/article", {}, { authorization: "Bearer wrong" })).status, 401);
  assert.equal((await request("/api/refresh", {}, { "oai-authenticated-user-id": "owner" })).status, 403);
  const denied = await (await request("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "save_article_summary", arguments: { article_id: "article-a", summary: "edit" } } },
    { "oai-authenticated-user-id": "owner" })).json();
  assert.equal(denied.result.isError, true);

  assert.equal(await syncReader(config, send), 1);
  const read = async () => (await (await request("/api/articles/article-a")).json()).article;
  assert.equal((await read()).summary, "First summary");
  await source.DB.prepare("UPDATE articles SET title = ?, summary = ?, summary_revision = 2 WHERE id = ?")
    .bind("Updated title", "Updated summary", "article-a").run();
  assert.equal(await syncReader(config, send), 1);
  assert.equal(await syncReader(config, send), 1);
  const article = await read();
  assert.equal(article.title, "Updated title");
  assert.equal(article.source_text, "Full article text");
  assert.equal(article.summary, "Updated summary");
  assert.equal(article.summary_revision, 2);
  const feeds = await (await request("/api/feeds")).json();
  assert.equal(feeds.can_write, false);
  assert.equal(feeds.feeds.length, 1);
  assert.equal(feeds.feeds[0].article_count, 1);
});
