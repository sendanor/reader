import markup from "./index.html";
import stylesheet from "./style.css";
import browserScript from "./client.txt";
import { InputError, addFeed, getArticle, listFeeds, refreshBatch, refreshFeed, searchArticles, setFeedEnabled } from "./archive.js";
import { importArticle } from "./mirror.js";
import { json, mcp } from "./mcp.js";

const security = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'",
};

async function readObject(request) {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    throw new InputError("The request content type must be application/json.", 415);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new InputError("Invalid JSON request.");
  return body;
}

const response = (body, type) => new Response(body, { headers: { ...security, "Content-Type": type } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const author = request.headers.get("oai-authenticated-user-id");
    const mirror = env.READER_WRITE_ACCESS === "mirror";
    const canWrite = !mirror && (Boolean(author?.trim()) || env.READER_WRITE_ACCESS === "open");
    try {
      const origin = request.headers.get("origin");
      if (method === "POST" && origin && origin !== url.origin)
        throw new InputError("Request origin rejected.", 403);
      if (path === "/mcp") return await mcp(request, env.DB, canWrite, mirror);
      if (method === "GET") {
        if (path === "/") return response(markup, "text/html; charset=utf-8");
        if (path === "/style.css") return response(stylesheet, "text/css; charset=utf-8");
        if (path === "/client.js") return response(browserScript, "text/javascript; charset=utf-8");
        if (path === "/api/feeds") return json({ ...await listFeeds(env.DB), can_write: canWrite, mirror });
        if (path === "/api/articles") return json(await searchArticles(env.DB, Object.fromEntries(url.searchParams)));
        if (path.startsWith("/api/articles/")) return json(await getArticle(env.DB, { article_id: path.slice(14) }));
      }
      if (method === "POST" && path === "/api/sync/article" && mirror) {
        if (!env.READER_SYNC_TOKEN || request.headers.get("authorization") !== "Bearer " + env.READER_SYNC_TOKEN)
          throw new InputError("A valid sync token is required.", 401);
        return json(await importArticle(env.DB, await readObject(request)));
      }
      if (method === "POST" && ["/api/refresh", "/api/feeds", "/api/feeds/enabled", "/api/feeds/refresh"].includes(path)) {
        if (mirror) throw new InputError("This archive is a read-only mirror.", 403);
        if (!canWrite) throw new InputError("Sign in to modify the archive.", 401);
        if (path === "/api/refresh") return json(await refreshBatch(env.DB, await readObject(request)));
        if (path === "/api/feeds") return json(await addFeed(env.DB, await readObject(request)));
        if (path === "/api/feeds/enabled") return json(await setFeedEnabled(env.DB, await readObject(request)));
        if (path === "/api/feeds/refresh") {
          const { feed_id } = await readObject(request);
          return json(await refreshFeed(env.DB, feed_id));
        }
      }
      return json({ error: "Page not found." }, 404);
    } catch (error) {
      if (!error.status) console.error(error);
      return json({ error: error.status ? error.message : "The archive operation failed." }, error.status ?? 500);
    }
  },
};
