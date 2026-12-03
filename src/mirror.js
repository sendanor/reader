import { InputError } from "./archive.js";
import { validateFeedUrl } from "./feed.js";

function field(value, name, max, optional = false) {
  if (optional && value === null) return null;
  if (typeof value !== "string" || value.length > max)
    throw new InputError("Invalid mirror field: " + name);
  return value;
}

function articleUrl(value) {
  if (value === null) return null;
  try {
    const url = new URL(field(value, "url", 2048));
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  throw new InputError("Invalid article URL.");
}

const fold = text => text.normalize("NFC").toLowerCase();

export async function importArticle(db, { feed, article }) {
  if (!feed || !article) throw new InputError("Feed and article are required.");
  let feedUrl;
  try { feedUrl = validateFeedUrl(feed.url); }
  catch { throw new InputError("Invalid source feed URL."); }
  const id = field(article.id, "id", 64);
  if (!id.trim()) throw new InputError("Missing source article ID.");
  const title = field(article.title, "title", 500);
  const url = articleUrl(article.url);
  const text = field(article.source_text, "source_text", 20000);
  const summary = field(article.summary, "summary", 12000, true);
  const revision = article.summary_revision;
  if (!Number.isSafeInteger(revision) || revision < 0) throw new InputError("Invalid summary revision.");

  // Both statements commit together. The destination keeps the source article ID
  // so links and repeated imports refer to the same record.
  await db.batch([
    db.prepare(`INSERT INTO feeds (url, title, label, enabled, created_at) VALUES (?, ?, ?, 0, ?)
      ON CONFLICT(url) DO UPDATE SET title = excluded.title, label = excluded.label`)
      .bind(feedUrl, field(feed.title, "feed title", 240, true), field(feed.label, "label", 240, true),
        field(feed.created_at, "created_at", 64)),
    db.prepare(`INSERT INTO articles (id, feed_id, source_key, title, url, published_at, archived_at,
        source_text, source_search, summary, summary_search, summary_revision, summary_updated_at)
      SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM feeds WHERE url = ?
      ON CONFLICT(id) DO UPDATE SET feed_id = excluded.feed_id, title = excluded.title,
        url = excluded.url, published_at = excluded.published_at, archived_at = excluded.archived_at,
        source_text = excluded.source_text, source_search = excluded.source_search,
        summary = excluded.summary, summary_search = excluded.summary_search,
        summary_revision = excluded.summary_revision, summary_updated_at = excluded.summary_updated_at
      WHERE excluded.summary_revision >= articles.summary_revision`)
      .bind(id, id, title, url, field(article.published_at, "published_at", 64, true),
        field(article.archived_at, "archived_at", 64), text, fold([title, url, text].join("\n")),
        summary, summary === null ? null : fold(summary), revision,
        field(article.summary_updated_at, "summary_updated_at", 64, true), feedUrl),
  ]);
  return { id };
}
