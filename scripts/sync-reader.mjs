import { pathToFileURL } from "node:url";

function origin(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.href !== url.origin + "/")
    throw new Error("Set each Reader URL to its HTTPS origin.");
  return url.origin;
}

export async function syncReader(env, send = fetch) {
  const source = origin(env.READER_SOURCE_URL);
  const target = origin(env.READER_TARGET_URL);
  if (source === target || !env.READER_SYNC_TOKEN)
    throw new Error("Set distinct Reader origins and a destination sync token.");

  async function request(base, path, headers, body) {
    const res = await send(base + path, { method: body ? "POST" : "GET", headers,
      body: body && JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(base + path + " returned HTTP " + res.status);
    return res.json();
  }

  const sourceHeaders = {};
  if (env.READER_SOURCE_SERVICE_KEY)
    sourceHeaders["OAI-Sites-Authorization"] = "Bearer " + env.READER_SOURCE_SERVICE_KEY;
  const targetHeaders = { Authorization: "Bearer " + env.READER_SYNC_TOKEN, "Content-Type": "application/json" };
  if (env.READER_TARGET_SERVICE_KEY)
    targetHeaders["OAI-Sites-Authorization"] = "Bearer " + env.READER_TARGET_SERVICE_KEY;

  const { feeds } = await request(source, "/api/feeds", sourceHeaders);
  const byId = new Map(feeds.map(feed => [feed.id, feed]));
  let offset = 0;
  let processed = 0;
  do {
    const page = await request(source, "/api/articles?limit=50&offset=" + offset, sourceHeaders);
    for (const item of page.articles) {
      const { article } = await request(source, "/api/articles/" + encodeURIComponent(item.id), sourceHeaders);
      const feed = byId.get(article.feed_id);
      if (!feed) throw new Error("The source feed list changed. Run the sync again.");
      const { url, title, label, created_at } = feed;
      const { summary_updated_by, ...content } = article;
      await request(target, "/api/sync/article", targetHeaders, { feed: { url, title, label, created_at }, article: content });
      processed++;
    }
    offset = page.next_offset;
  } while (offset !== null);
  return processed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log("Articles processed:", await syncReader(process.env));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
