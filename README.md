# DocuExtract AI

[Live app](https://docuextract-ai.pbalachandra002.workers.dev/) · [Code](https://github.com/PBALACHANDRA123/DocuExtract-AI)

Sign-in is limited to one Google account, so the screenshot is the running console rather than a public demo.

![An invoice parsed and saved: header fields, both line items, and the totals reconciled to the cent](docs/screenshots/console.png)

Turn invoice text into checked records: parse every line item, reconcile the totals to the cent, and keep a searchable history that belongs to one account.

The original Python demo is still here and still tested. The product is the hosted Worker in `hosting/`.

## What it does

- **Parses a strict invoice layout.** One `Label: value` per line, items as `name | quantity | unit price`, money always to two decimals. Vendor and reference are optional.
- **Reconciles instead of guessing.** The total must equal the sum of the line items, dates must be real calendar dates, and a currency must be a three-letter code. Anything that does not add up is rejected with a message that says which line and by how much, so a typo never becomes a stored invoice.
- **Keeps a private history per account.** Each record is stored against the signed-in ChatGPT account. Listing, reading, deleting, searching and CSV export are all scoped to that account; another account gets a 404, never a peek.
- **Deduplicates.** The same invoice text is stored once per account, and a repeat paste tells you it was already there instead of creating a second row.
- **Ships a real console.** Paste or load the example, see the parsed fields and line items, browse the history with totals per currency, search, open a record, delete it, export CSV.

## What it does not do

- **No OCR and no PDF reading.** It reads text you paste. A scanned invoice needs a text layer first.
- **No model inference.** The parser is deterministic and the text never leaves the request; there is no LLM in this path.
- **No multi-user sharing or roles.** One account owns its own rows; there are no teams, invitations or admin views.
- **No payments, tax rules or accounting export** beyond the CSV.
- **The layout is strict on purpose.** Free-form invoices from arbitrary vendors will be rejected until they are converted to the documented shape.

## Run it locally

The product is a Cloudflare Worker with a D1 database. Node 22+ is enough for the tests.

```sh
npm ci
npm run check
npm test          # parser, API, isolation, pagination, CSV, rate limits
npm run build     # dist/server/index.js
```

`npx wrangler dev` with a D1 binding named `DB` runs it locally.

The original Python demo:

```sh
python app.py     # http://127.0.0.1:8000
python -m unittest -v
```

## API

Every `/api` route except `/api/session` requires a verified Google session for the configured owner. The public Worker does not accept identity headers as credentials.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/session` | `{signedIn}` for the console |
| POST | `/api/extract` | `{text}` -> parsed document, saved; `201` new, `200` duplicate |
| GET | `/api/documents?q=&limit=&cursor=` | Page of that account's invoices |
| GET | `/api/documents/:id` | One invoice |
| DELETE | `/api/documents/:id` | Delete one invoice |
| GET | `/api/summary` | Totals per currency and per month |
| GET | `/api/export.csv` | CSV of that account's invoices, one row per line item |
| GET | `/health` | `{ok, db, version}`; `503` when D1 is unreachable |
| GET | `/metrics` | Request counters |

Limits: 24 KiB request body, 20,000 characters of invoice text, 200 line items, 120 requests per account per minute.

## Data

`documents` in D1, one row per invoice per account, with the line items as JSON. See `drizzle/0001_documents.sql`. The Worker creates the same schema on first use, so a fresh database works without a migration step; apply the SQL with `wrangler d1 migrations apply` when you want it managed.

## Tests

`npm test` runs 12 tests against the real parser and the real worker, using a D1 shim over SQLite so the SQL itself is exercised: parsing and reconciliation, malformed input, account isolation on every route, deduplication, pagination, summary totals, CSV escaping, and rate limiting.

## Layout

```
hosting/engine.mjs   parser, money and CSV helpers
hosting/store.mjs    D1 queries, always scoped by owner
hosting/worker.mjs   routing, identity, limits, health, metrics
hosting/ui.client    console
test/                parser and worker tests
app.py, engine.py    original Python demo
```

MIT.
