import { SaxesParser } from "saxes";
import { decodeHTMLStrict } from "entities";

const maxBytes = 5 * 1024 * 1024;

export function plainText(value, limit) {
  const text = value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/?(?:p|div|br|h[1-6]|li|blockquote|section|article)\b[^>]*>/gi, "\n")
    .replace(/<!--[\s\S]*?-->|<\/?[a-z][^>]*>/gi, "");
  return decodeHTMLStrict(text)
    .replace(/[^\S\n]+/g, " ").replace(/\s*\n\s*/g, "\n")
    .trim().slice(0, limit);
}

function articleUrl(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    return url.href.length <= 2048 ? url.href : null;
  } catch {
    return null;
  }
}

export function parseFeed(xml, feedUrl) {
  const parser = new SaxesParser({ xmlns: true });
  const stack = [];
  const items = [];
  let feedTitle = "";
  let feedType;
  let entry;
  let containerFound = false;
  const atom = "http://www.w3.org/2005/Atom";
  parser.on("doctype", () => { throw new Error("Syöte sisältää XML:n DTD-määrityksen."); });
  parser.on("opentag", tag => {
    const name = tag.local.toLowerCase();
    const parent = stack.at(-1);
    const inheritedBase = parent?.base ?? feedUrl;
    const base = articleUrl(tag.attributes["xml:base"]?.value, inheritedBase) ?? inheritedBase;
    if (stack.length >= 64) throw new Error("Syötteen XML-rakenne on liian syvä.");
    if (!parent) {
      if (name === "feed" && (!tag.uri || tag.uri === atom)) feedType = "atom";
      if (name === "rss" || name === "rdf") feedType = name;
      if (!feedType) throw new Error("Osoite ei palauttanut RSS- tai Atom-syötettä.");
      containerFound = feedType === "atom";
    }
    const directContainer = feedType === "atom" ? stack.length === 1 :
      stack.length === 2 && parent?.name === "channel";
    if (name === "channel" && stack.length === 1 && feedType !== "atom") containerFound = true;
    const entryStart = feedType === "atom"
      ? directContainer && name === "entry"
      : name === "item" && (directContainer || (feedType === "rdf" && stack.length === 1));
    if (entryStart) entry = { depth: stack.length, fields: Object.create(null) };
    const field = entry && stack.length === entry.depth + 1
      ? (tag.uri === "http://purl.org/dc/elements/1.1/" && name === "date" ? "date" :
        ["title", "id", "guid", "link", "published", "updated", "pubdate", "description", "summary", "content", "encoded", "date"].includes(name) ? name : null)
      : null;
    const feedField = !entry && directContainer && name === "title";
    const permalink = field === "guid" && tag.attributes.isPermaLink?.value.toLowerCase() !== "false";
    const textFrame = field || feedField ? { text: "" } : parent?.textFrame;
    stack.push({ name, base, field, feedField, entryStart, textFrame, permalink });
    if (field === "link" && tag.attributes.href?.value && !entry.fields.link) {
      const rel = tag.attributes.rel?.value ?? "alternate";
      if (rel === "alternate") entry.fields.link = articleUrl(tag.attributes.href.value, base);
    }
    if (!entryStart && !field && !feedField && ["p", "div", "br", "li"].includes(name) && textFrame) textFrame.text += "\n";
  });
  const append = value => {
    const target = stack.at(-1)?.textFrame;
    if (target && target.text.length < 64000) target.text += value.slice(0, 64000 - target.text.length);
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    const frame = stack.pop();
    if (frame.feedField) feedTitle = plainText(frame.textFrame.text, 240);
    if (frame.field && !entry.fields[frame.field]) {
      const value = frame.textFrame.text.trim();
      entry.fields[frame.field] = frame.field === "link" ? articleUrl(value, frame.base) : value;
      if (frame.permalink && /^https?:\/\//i.test(value)) entry.fields.permalink = articleUrl(value, frame.base);
    }
    if (!frame.entryStart) return;
    const fields = entry.fields;
    const title = plainText(fields.title ?? "", 500);
    const sourceText = plainText(fields.encoded || fields.content || fields.description || fields.summary || "", 20000);
    const rawDate = fields.published || fields.pubdate || fields.date || fields.updated;
    const timestamp = Date.parse(rawDate);
    const published = Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
    const url = fields.link ?? fields.permalink ?? null;
    const key = fields.id || fields.guid || url || (title ? JSON.stringify([title, published]) : null);
    if (key && (title || url || sourceText)) items.push({
      key: key.slice(0, 4096), url, title: title || "Nimetön artikkeli", published, sourceText,
    });
    entry = null;
  });
  parser.write(xml).close();
  if (!containerFound) throw new Error("RSS-syötteen kanava puuttuu.");
  return { title: feedTitle || null, items };
}

export function validateFeedUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Anna syötteen täydellinen HTTPS-osoite.");
  }
  const host = url.hostname;
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.href.length > 2048 ||
      !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{1,62}$/.test(host) ||
      /\.(?:local|localhost|test|invalid|example|internal|onion|home|lan|arpa)$/.test(host) ||
      /(?:^|\.)(?:webcache|cloudflare-dns)\.com$/.test(host)) {
    throw new Error("Syötteen täytyy olla julkisessa HTTPS-osoitteessa.");
  }
  url.hash = "";
  return url.href;
}

function publicAddress(type, address) {
  if (type === 28) return /^[23][0-9a-f]{3}:/i.test(address) && !/^(?:2001:0?:|2001:db8:|2002:|3fff:)/i.test(address);
  const [a, b, c] = address.split(".").map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 100 && b >= 64 && b < 128) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b < 32) && !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113);
}

async function ensurePublicHost(url, signal) {
  const hostname = new URL(url).hostname;
  const answers = await Promise.all(["A", "AAAA"].map(async type => {
    const dns = new URL("https://cloudflare-dns.com/dns-query");
    dns.searchParams.set("name", hostname);
    dns.searchParams.set("type", type);
    const response = await fetch(dns, { headers: { Accept: "application/dns-json" }, signal });
    if (!response.ok) throw new Error("Syötteen DNS-tarkistus epäonnistui.");
    const result = await response.json();
    if (result.Status !== 0) throw new Error("Syötteen verkkotunnusta ei voitu selvittää.");
    return (result.Answer ?? []).filter(record => record.type === 1 || record.type === 28);
  }));
  const addresses = answers.flat();
  if (!addresses.length || addresses.some(record => !publicAddress(record.type, record.data))) {
    throw new Error("Syötteen osoite ei ole julkinen.");
  }
}

async function readXml(response) {
  if (!response.body) throw new Error("Syötteen vastaus oli tyhjä.");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("Syöte ylittää 5 Mt:n kokorajan.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const prefix = new TextDecoder().decode(bytes.subarray(0, 256));
  const charset = prefix.match(/<\?xml[^>]+encoding\s*=\s*["']([a-z0-9_-]+)["']/i)?.[1] ??
    response.headers.get("content-type")?.match(/charset\s*=\s*["']?([a-z0-9_-]+)/i)?.[1] ?? "utf-8";
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" :
    bytes[0] === 254 && bytes[1] === 255 ? "utf-16be" : charset;
  return new TextDecoder(encoding).decode(bytes);
}

export async function fetchFeed(feed) {
  let url = validateFeedUrl(feed.url);
  const signal = AbortSignal.timeout(14000);
  for (let hop = 0; hop <= 4; hop += 1) {
    await ensurePublicHost(url, signal);
    const headers = { Accept: "application/atom+xml, application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.3" };
    if (feed.etag) headers["If-None-Match"] = feed.etag;
    if (feed.last_modified) headers["If-Modified-Since"] = feed.last_modified;
    const response = await fetch(url, { headers, signal, redirect: "manual" });
    if (response.status === 304) return null;
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new Error("Syötteen uudelleenohjauksesta puuttuu osoite.");
      url = validateFeedUrl(new URL(location, url).href);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Syötteen palvelin vastasi HTTP " + response.status + ".");
    }
    return {
      ...parseFeed(await readXml(response), url),
      etag: response.headers.get("etag")?.slice(0, 1024) ?? null,
      lastModified: response.headers.get("last-modified")?.slice(0, 128) ?? null,
    };
  }
  throw new Error("Syötteellä on liian monta uudelleenohjausta.");
}
