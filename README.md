# Sendanor Reader

Sendanor Reader is a private ChatGPT Sites app for following RSS and Atom feeds.
The web interface and MCP server share the Sites D1 database bound as `DB`.

To subscribe, enter the feed's direct, public HTTPS URL. The archive stores
each article's title, timestamp, source URL, and text from the feed. When a
feed publishes an update with the same identifier, the archive updates the
source fields. Summaries are stored separately. Pausing a feed keeps its
articles available in the archive.

## Working with articles over MCP

Use `search_articles` to find an article, `get_article` to read it, and
`save_article_summary` to save a summary. When editing an existing summary,
pass the `summary_revision` returned by `get_article` as `expected_revision`
to avoid overwriting a concurrent edit.

## Scheduled refreshes

A scheduled task linked to the private Site retrieves the current service key
from the Site and sends `POST /api/refresh` with the JSON body `{"after":0}`.
Use the returned `next_after` value as `after` in the next request. The refresh
is complete when `next_after` is `null`. The `processed` list reports errors
for individual feeds, and the web interface displays them. Later refreshes
can proceed after an earlier error.

## Local development

Run the build and tests with Node.js 24.

```sh
npm ci
npm run build
npm test
```
