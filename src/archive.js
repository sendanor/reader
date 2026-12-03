import { fetchFeed, validateFeedUrl } from "./feed.js";

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const now = () => new Date().toISOString();
const fold = value => value.normalize("NFC").toLocaleLowerCase("fi");
const feedFields = "id, url, title, label, enabled, checked_at, synced_at, error, created_at";
const articleFields = "a.id, a.feed_id, a.url, a.title, a.published_at, a.archived_at, a.summary_updated_at, a.summary_revision";
const joinFeed = "FROM articles a JOIN feeds f ON f.id = a.feed_id";
const feedName = "COALESCE(f.label, f.title, f.url) AS feed_name";

export function integer(value, fallback, min, max) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value)))
    throw new InputError("Anna kelvollinen kokonaisluku.");
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max)
    throw new InputError("Luku on sallitun välin ulkopuolella.");
  return number;
}

function requiredFeedId(value) {
  const id = integer(value, null, 1, Number.MAX_SAFE_INTEGER);
  if (id === null) throw new InputError("Syötteen tunniste puuttuu.");
  return id;
}

function checkedText(value, maxLength, label) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength)
    throw new InputError(label + " pitää olla 1–" + maxLength + " merkkiä.");
  return value.trim();
}

export async function listFeeds(db) {
  const { results } = await db.prepare(`SELECT ${feedFields},
    (SELECT COUNT(*) FROM articles a WHERE a.feed_id = feeds.id) AS article_count
    FROM feeds ORDER BY COALESCE(label, title, url) COLLATE NOCASE, id`).all();
  return { feeds: results };
}

export async function addFeed(db, { url, label }) {
  const input = checkedText(url, 2048, "Osoitteen");
  let normalized;
  try {
    normalized = validateFeedUrl(input);
  } catch (error) {
    throw new InputError(error.message);
  }
  const name = label == null || label === "" ? null : checkedText(label, 240, "Nimen");
  const inserted = await db.prepare(`INSERT INTO feeds (url, label, created_at)
    VALUES (?, ?, ?) ON CONFLICT(url) DO NOTHING RETURNING ${feedFields}`)
    .bind(normalized, name, now()).first();
  const feed = inserted ?? await db.prepare(`SELECT ${feedFields} FROM feeds WHERE url = ?`)
    .bind(normalized).first();
  return { feed, created: Boolean(inserted) };
}

export async function setFeedEnabled(db, { feed_id, enabled }) {
  const id = requiredFeedId(feed_id);
  if (typeof enabled !== "boolean") throw new InputError("Syötteen tilan pitää olla totuusarvo.");
  const value = Number(enabled);
  const feed = await db.prepare(`UPDATE feeds SET enabled = ?,
    lease = CASE WHEN enabled = ? THEN lease ELSE NULL END,
    lease_until = CASE WHEN enabled = ? THEN lease_until ELSE NULL END
    WHERE id = ? RETURNING ${feedFields}`).bind(value, value, value, id).first();
  if (!feed) throw new InputError("Syötettä ei löydy.", 404);
  return { feed };
}

function escapeLike(value) {
  return value.replace(/[\\_%]/g, character => "\\" + character);
}

export async function searchArticles(db, { query = "", feed_id, summary = "any", limit, offset }) {
  if (typeof query !== "string" || query.length > 200) throw new InputError("Hakusana voi olla enintään 200 merkkiä.");
  if (!["any", "with", "without"].includes(summary)) throw new InputError("Yhteenvetosuodatin on virheellinen.");
  const size = integer(limit, 20, 1, 50);
  const position = integer(offset, 0, 0, 10000000);
  const feedId = integer(feed_id, null, 1, Number.MAX_SAFE_INTEGER);
  const words = fold(query).trim().split(/\s+/).filter(Boolean);
  if (words.length > 20) throw new InputError("Haussa voi olla enintään 20 sanaa.");
  const clauses = [];
  const args = [];
  if (feedId !== null) {
    clauses.push("a.feed_id = ?");
    args.push(feedId);
  }
  if (summary !== "any") clauses.push(summary === "with" ? "a.summary IS NOT NULL" : "a.summary IS NULL");
  for (const word of words) {
    clauses.push("(a.source_search LIKE ? ESCAPE '\\' OR a.summary_search LIKE ? ESCAPE '\\')");
    const pattern = "%" + escapeLike(word) + "%";
    args.push(pattern, pattern);
  }
  const where = clauses.length ? "WHERE " + clauses.join(" AND ") : "";
  const result = await db.prepare(`SELECT ${articleFields}, ${feedName},
    SUBSTR(a.source_text, 1, 280) AS excerpt, SUBSTR(a.summary, 1, 280) AS summary
    ${joinFeed} ${where}
    ORDER BY COALESCE(a.published_at, a.archived_at) DESC, a.id DESC LIMIT ? OFFSET ?`)
    .bind(...args, size + 1, position).all();
  const { results } = result;
  return { articles: results.slice(0, size), next_offset: results.length > size ? position + size : null };
}

export async function getArticle(db, { article_id }) {
  const id = checkedText(article_id, 64, "Tunnisteen");
  const article = await db.prepare(`SELECT ${articleFields}, ${feedName}, a.source_text,
    a.summary, a.summary_updated_by ${joinFeed} WHERE a.id = ?`).bind(id).first();
  if (!article) throw new InputError("Artikkelia ei löydy.", 404);
  return { article };
}

export async function saveSummary(db, { article_id, summary, expected_revision }, author) {
  const id = checkedText(article_id, 64, "Tunnisteen");
  const body = checkedText(summary, 12000, "Yhteenvedon");
  const revision = integer(expected_revision, null, 0, Number.MAX_SAFE_INTEGER);
  const saved = await db.prepare(`UPDATE articles SET summary = ?, summary_search = ?,
    summary_updated_at = ?, summary_updated_by = ?, summary_revision = summary_revision + 1
    WHERE id = ? AND (? IS NULL OR summary_revision = ?)
    RETURNING id, summary, summary_updated_at, summary_revision`)
    .bind(body, fold(body), now(), author, id, revision, revision).first();
  if (saved) return { article: saved };
  await getArticle(db, { article_id: id });
  throw new InputError("Yhteenveto on muuttunut. Hae nykyinen versio ja yritä uudelleen.", 409);
}

const storeArticle = `INSERT INTO articles
  (id, feed_id, source_key, url, title, published_at, archived_at, source_text, source_search)
  SELECT ?, feeds.id, ?, ?, ?, ?, ?, ?, ? FROM feeds WHERE feeds.id = ? AND feeds.lease = ?
  ON CONFLICT(feed_id, source_key) DO UPDATE SET url = COALESCE(excluded.url, articles.url),
    title = excluded.title, published_at = COALESCE(excluded.published_at, articles.published_at),
    source_text = CASE WHEN excluded.source_text = '' THEN articles.source_text ELSE excluded.source_text END,
    source_search = CASE WHEN excluded.source_text = '' THEN articles.source_search ELSE excluded.source_search END`;

export async function refreshFeed(db, value) {
  const id = requiredFeedId(value);
  const lease = crypto.randomUUID();
  const checkedAt = now();
  const claimed = await db.prepare(`UPDATE feeds SET lease = ?, lease_until = ?, checked_at = ?
    WHERE id = ? AND enabled = 1 AND (lease_until IS NULL OR lease_until < ?) RETURNING *`)
    .bind(lease, Date.now() + 120000, checkedAt, id, Date.now()).first();
  if (!claimed) {
    const feed = await db.prepare("SELECT enabled FROM feeds WHERE id = ?").bind(id).first();
    if (!feed) throw new InputError("Syötettä ei löydy.", 404);
    return { feed_id: id, status: feed.enabled ? "busy" : "paused" };
  }
  let leaseResult;
  try {
    const data = await fetchFeed(claimed);
    if (!data) {
      leaseResult = await db.prepare(`UPDATE feeds SET synced_at = ?, error = NULL, lease = NULL, lease_until = NULL
        WHERE id = ? AND lease = ?`).bind(now(), id, lease).run();
      return { feed_id: id, status: leaseResult.meta.changes ? "unchanged" : "superseded" };
    }
    const items = [...new Map(data.items.map(item => [item.key, item])).values()];
    for (let index = 0; index < items.length; index += 30) {
      await db.batch(items.slice(index, index + 30).map(item => db.prepare(storeArticle).bind(
        crypto.randomUUID(), item.key, item.url, item.title, item.published, checkedAt,
        item.sourceText, fold(item.title + "\n" + (item.url ?? "") + "\n" + item.sourceText), id, lease,
      )));
    }
    leaseResult = await db.prepare(`UPDATE feeds SET title = COALESCE(?, title), etag = ?, last_modified = ?, synced_at = ?,
      error = NULL, lease = NULL, lease_until = NULL WHERE id = ? AND lease = ?`)
      .bind(data.title, data.etag, data.lastModified, now(), id, lease).run();
    return { feed_id: id, status: leaseResult.meta.changes ? "ok" : "superseded", entries: items.length };
  } catch (error) {
    const timeout = error.name === "TimeoutError" || error.name === "AbortError";
    const message = timeout ? "Syötteen nouto aikakatkaistiin." : String(error.message).slice(0, 240);
    leaseResult = await db.prepare(`UPDATE feeds SET error = ?, lease = NULL, lease_until = NULL
      WHERE id = ? AND lease = ?`).bind(message, id, lease).run();
    return { feed_id: id, status: leaseResult.meta.changes ? "error" : "superseded", error: message };
  }
}

export async function refreshBatch(db, { after = 0 }) {
  const cursor = integer(after, 0, 0, Number.MAX_SAFE_INTEGER);
  const { results } = await db.prepare("SELECT id FROM feeds WHERE enabled = 1 AND id > ? ORDER BY id LIMIT 4")
    .bind(cursor).all();
  const processed = await Promise.all(results.slice(0, 3).map(feed => refreshFeed(db, feed.id)));
  return { processed, next_after: results.length > 3 ? results[2].id : null };
}
