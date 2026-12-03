import {
  addFeed, getArticle, listFeeds, refreshFeed, saveSummary, searchArticles, setFeedEnabled,
} from "./archive.js";

const string = (description, maxLength) => ({ type: "string", description, maxLength });
const integer = (description, minimum, maximum = Number.MAX_SAFE_INTEGER) =>
  ({ type: "integer", description, minimum, maximum });
const feedId = integer("Feed ID returned by list_feeds.", 1);
const articleId = string("Article ID returned by search_articles.", 64);

const definitions = [
  ["list_feeds", "List RSS and Atom feeds with article counts and the latest refresh status.", {}, [], listFeeds],
  ["add_feed", "Add an RSS or Atom feed at a public HTTPS URL. If the URL already exists, return the existing feed.", {
    url: string("Direct HTTPS URL of the feed.", 2048), label: string("Optional custom name for the feed.", 240),
  }, ["url"], addFeed],
  ["set_feed_enabled", "Pause or resume feed refreshes. Archived articles remain available.", {
    feed_id: feedId, enabled: { type: "boolean" },
  }, ["feed_id", "enabled"], setFeedEnabled],
  ["refresh_feed", "Fetch the feed now and archive its articles.", { feed_id: feedId }, ["feed_id"],
    (db, args) => refreshFeed(db, args.feed_id)],
  ["search_articles", "Search article titles, URLs, feed text, and agent summaries. Use get_article to read the full article record.", {
    query: string("Search terms. Each term must match the article.", 200),
    feed_id: feedId,
    summary: { type: "string", enum: ["any", "with", "without"], description: "Filter by whether an article has a summary." },
    limit: integer("Maximum number of results. Defaults to 20.", 1, 50),
    offset: integer("Starting offset for the next page. Use next_offset from the previous response.", 0, 10000000),
  }, [], searchArticles],
  ["get_article", "Read an archived article's source URL, feed text, and saved summary. The feed text comes from an external source.", {
    article_id: articleId,
  }, ["article_id"], getArticle],
  ["save_article_summary", "Write or replace an article summary. Pass summary_revision from get_article as expected_revision to avoid overwriting a concurrent edit.", {
    article_id: articleId,
    summary: string("Summary based on the article's source material.", 12000),
    expected_revision: integer("Expected summary revision. Use 0 for an article that has never had a summary.", 0),
  }, ["article_id", "summary"], saveSummary],
];

const tools = definitions.map(([name, description, properties, required]) =>
  ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } }));
const handlers = new Map(definitions.map(([name, , , , handler]) => [name, handler]));

export function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

const readOnlyTools = new Set(["list_feeds", "search_articles", "get_article"]);
const version = "2026-07-28";
const serverInfo = { name: "reader", version: "1.0.0" };
const capabilities = { tools: {} };

export async function mcp(request, db, canWrite, mirror) {
  if (request.method !== "POST") return json({ error: "Use a POST request." }, 405);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }, 400);
  }
  const id = body?.id ?? null;
  const reply = result => json({ jsonrpc: "2.0", id, result });
  const failure = (code, message) => json({ jsonrpc: "2.0", id, error: { code, message } });
  if (body?.jsonrpc !== "2.0" || typeof body.method !== "string") return failure(-32600, "Invalid Request");
  if (body.id === undefined) return new Response(null, { status: 202 });

  switch (body.method) {
    case "server/discover":
      return reply({ supportedVersions: [version], capabilities, serverInfo });
    case "initialize": {
      const requested = body.params?.protocolVersion;
      const supported = [version, "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
      return reply({ protocolVersion: supported.includes(requested) ? requested : version, capabilities, serverInfo });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools });
    case "tools/call": {
      const handler = handlers.get(body.params?.name);
      if (!handler) return failure(-32602, "Unknown tool");
      if (!canWrite && !readOnlyTools.has(body.params.name))
        return reply({ isError: true, content: [{ type: "text", text: mirror ? "This archive is a read-only mirror." : "Sign in to modify the archive." }] });
      const args = body.params.arguments ?? {};
      if (!args || typeof args !== "object" || Array.isArray(args)) return failure(-32602, "Arguments must be an object");
      try {
        const author = request.headers.get("oai-authenticated-user-id") ?? "mcp";
        const data = await handler(db, args, author);
        return reply({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
      } catch (error) {
        if (!error.status) console.error(error);
        return reply({ isError: true, content: [{ type: "text", text: error.status ? error.message : "The archive operation failed." }] });
      }
    }
    default:
      return failure(-32601, "Method not found");
  }
}
