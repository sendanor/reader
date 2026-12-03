import markup from "./index.html";
import stylesheet from "./style.css";
import browserScript from "./client.txt";
import { InputError, addFeed, getArticle, listFeeds, refreshBatch, refreshFeed, saveSummary, searchArticles, setFeedEnabled } from "./archive.js";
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
    try {
      if (path === "/mcp") return await mcp(request, env.DB);
      if (method === "GET") {
        if (path === "/") return response(markup, "text/html; charset=utf-8");
        if (path === "/style.css") return response(stylesheet, "text/css; charset=utf-8");
        if (path === "/client.js") return response(browserScript, "text/javascript; charset=utf-8");
        if (path === "/api/feeds") return json(await listFeeds(env.DB));
        if (path === "/api/articles") return json(await searchArticles(env.DB, Object.fromEntries(url.searchParams)));
        if (path.startsWith("/api/articles/")) return json(await getArticle(env.DB, { article_id: path.slice(14) }));
      }
      if (method === "POST") {
        const origin = request.headers.get("origin");
        if (origin && new URL(origin).host !== url.host)
          throw new InputError("Request origin rejected.", 403);
        if (path === "/api/refresh") return json(await refreshBatch(env.DB, await readObject(request)));
        if (path === "/api/feeds") return json(await addFeed(env.DB, await readObject(request)));
        if (path === "/api/feeds/enabled") return json(await setFeedEnabled(env.DB, await readObject(request)));
        if (path === "/api/feeds/refresh") {
          const { feed_id } = await readObject(request);
          return json(await refreshFeed(env.DB, feed_id));
        }
        if (path === "/api/summary") return json(await saveSummary(env.DB, await readObject(request), author ?? "site"));
      }
      return json({ error: "Page not found." }, 404);
    } catch (error) {
      if (!error.status) console.error(error);
      return json({ error: error.status ? error.message : "The archive operation failed." }, error.status ?? 500);
    }
  },
};
