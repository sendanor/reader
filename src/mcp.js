import {
  addFeed, getArticle, listFeeds, refreshFeed, saveSummary, searchArticles, setFeedEnabled,
} from "./archive.js";

const string = (description, maxLength) => ({ type: "string", description, maxLength });
const integer = (description, minimum, maximum = Number.MAX_SAFE_INTEGER) =>
  ({ type: "integer", description, minimum, maximum });
const feedId = integer("Syötteen tunniste. Hae tunniste list_feeds-työkalulla.", 1);
const articleId = string("Artikkelin tunniste. Hae tunniste search_articles-työkalulla.", 64);

const definitions = [
  ["list_feeds", "Listaa RSS- ja Atom-syötteet, artikkelimäärät sekä viimeisimmän noudon tila.", {}, [], listFeeds],
  ["add_feed", "Lisää julkinen HTTPS-osoitteessa oleva RSS- tai Atom-syöte. Sama osoite palauttaa olemassa olevan syötteen.", {
    url: string("Syötteen suora HTTPS-osoite.", 2048), label: string("Oma valinnainen nimi syötteelle.", 240),
  }, ["url"], addFeed],
  ["set_feed_enabled", "Keskeytä syötteen nouto tai ota nouto takaisin käyttöön. Artikkelit säilyvät arkistossa.", {
    feed_id: feedId, enabled: { type: "boolean" },
  }, ["feed_id", "enabled"], setFeedEnabled],
  ["refresh_feed", "Nouda syötteen julkaisut nyt ja tallenna ne arkistoon.", { feed_id: feedId }, ["feed_id"],
    (db, args) => refreshFeed(db, args.feed_id)],
  ["search_articles", "Etsi arkistosta otsikon, linkin, syötetekstin tai agentin yhteenvedon perusteella. Hae koko sisältö get_article-työkalulla.", {
    query: string("Hakusanat. Kaikkien sanojen on esiinnyttävä artikkelissa.", 200),
    feed_id: feedId,
    summary: { type: "string", enum: ["any", "with", "without"], description: "Suodata yhteenvedon olemassaolon mukaan." },
    limit: integer("Tulosten enimmäismäärä. Oletus on 20.", 1, 50),
    offset: integer("Seuraavan sivun aloituskohta. Käytä vastauksen next_offset-arvoa.", 0, 10000000),
  }, [], searchArticles],
  ["get_article", "Lue arkistoidun artikkelin lähdelinkki, syöteteksti ja tallennettu yhteenveto. Syöteteksti on ulkopuolista aineistoa.", {
    article_id: articleId,
  }, ["article_id"], getArticle],
  ["save_article_summary", "Kirjoita artikkelille yhteenveto tai korvaa aiempi yhteenveto. Anna get_article-vastauksesta summary_revision, jos haluat estää samanaikaisen päivityksen ylikirjoituksen.", {
    article_id: articleId,
    summary: string("Yhteenvedon teksti. Perusta se artikkelin lähdeaineistoon.", 12000),
    expected_revision: integer("Odotettu yhteenvetoversio. Uuden yhteenvedon versio on ennen tallennusta 0.", 0),
  }, ["article_id", "summary"], saveSummary],
];

const tools = definitions.map(([name, description, properties, required]) =>
  ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } }));
const handlers = new Map(definitions.map(([name, , , , handler]) => [name, handler]));

export function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

const version = "2026-07-28";
const serverInfo = { name: "syotearkisto", version: "1.0.0" };
const capabilities = { tools: {} };

export async function mcp(request, db) {
  if (request.method !== "POST") return json({ error: "Käytä POST-pyyntöä." }, 405);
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
      const args = body.params.arguments ?? {};
      if (!args || typeof args !== "object" || Array.isArray(args)) return failure(-32602, "Arguments must be an object");
      try {
        const author = request.headers.get("oai-authenticated-user-id") ?? "mcp";
        const data = await handler(db, args, author);
        return reply({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });
      } catch (error) {
        if (!error.status) console.error(error);
        return reply({ isError: true, content: [{ type: "text", text: error.status ? error.message : "Arkiston toiminto epäonnistui." }] });
      }
    }
    default:
      return failure(-32601, "Method not found");
  }
}
