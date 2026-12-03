# Sendanor Reader

Sendanor Reader is a ChatGPT Sites app for following RSS and Atom feeds.
The web interface and MCP server share the Sites D1 database bound as `DB`.

To subscribe, enter the feed's direct, public HTTPS URL. The archive stores
each article's title, timestamp, source URL, and text from the feed. When a
feed publishes an update with the same identifier, the archive updates the
source fields. Summaries are stored separately. Pausing a feed keeps its
articles available in the archive.

## Instance access

The default configuration requires a signed-in Sites user to add, pause, or
refresh feeds and to save summaries. Anyone who can view the Site can read the
shared archive. Any signed-in viewer can write to it. Summaries are read-only
in the web interface. Use the MCP tool to edit them.

For an instance that accepts anonymous writes, set the runtime environment
variable `READER_WRITE_ACCESS=open` and deploy that instance. An unset
variable uses authenticated writes. Set `mirror` for a sync-only destination as described below. The Site's own audience
and MCP authentication still apply in both modes. When self-hosting, only
expose the Worker behind an authenticating proxy that strips incoming
`oai-authenticated-user-id` headers and supplies its own verified user ID.

## Working with articles over MCP

Use `search_articles` to find an article, `get_article` to read it, and
`save_article_summary` to save a summary. When editing an existing summary,
pass the `summary_revision` returned by `get_article` as `expected_revision`
to avoid overwriting a concurrent edit.

## Scheduled refreshes

For unattended updates on a protected instance, use an authenticated Reader
MCP connection. Call `list_feeds` and then `refresh_feed` for each enabled
feed. Record individual failures and continue with the other feeds.

Authenticated web clients can also send `POST /api/refresh` with
`{"after":0}` and pass each returned `next_after` as `after` until it is
`null`. Sites service access alone does not provide a signed-in user ID.

## Local development

Run the build and tests with Node.js 24.

```sh
npm ci
npm run build
npm test
```

## Sync a Sites Reader to a second Reader

Deploy this repository with a separate, empty D1 database for the destination.
Set `READER_WRITE_ACCESS=mirror` and configure `READER_SYNC_TOKEN` as a
runtime secret with a random value of at least 32 bytes. Mirror mode allows
visitors to read articles and summaries. It disables ordinary web and MCP
writes for all visitors. Only the authenticated sync endpoint can import data.

Run the sync command on a trusted host with Node.js 24. Configure these
environment variables through the host's secret manager:

- `READER_SOURCE_URL`: source origin, such as `https://reader.jheusala.chatgpt.site`.
- `READER_SOURCE_SERVICE_KEY`: Sites service key for a private source.
- `READER_TARGET_URL`: destination HTTPS origin.
- `READER_SYNC_TOKEN`: same secret configured on the destination.
- `READER_TARGET_SERVICE_KEY`: Sites service key if the destination is also private.

```sh
node scripts/sync-reader.mjs
```

The existing source read API is sufficient. Each run scans the archive and
copies article text, links, timestamps, summaries, and feed names. Source
article IDs stay stable. Run one sync at a time per destination. Rerun after
a failure or source changes during pagination. A later run picks up edits;
source deletions do not delete destination records. To keep the mirror current,
schedule this command on the trusted host once the destination is installed.
