# aitm-canary-worker

A small, reusable Cloudflare Worker that records what it can observe about each
incoming request and returns a 1×1 transparent GIF. Records persist in a D1
(SQLite) database. Clone it, rename, deploy.

It is a general-purpose "web canary" / request logger. One use is studying the
attribution gap in AiTM (adversary-in-the-middle) sign-in detection: a canary
can observe a request but cannot, on its own, reliably say *which user* it
belongs to. It works equally as a view counter or any other edge-logged pixel.

## Architecture

```
GitHub (source) ──push──▶ CI ──wrangler deploy──▶ Cloudflare edge (runs the Worker)
                                                        │ on each request
                                                        ▼
                                                   D1 (persistent SQLite)
```

The Worker is stateless and ephemeral; it holds no data. D1 lives on Cloudflare,
independent of the Worker, and survives redeploys and idle time. The Worker only
reads and writes rows — it never creates the database or the table.

## What each request records

Observed by Cloudflare (hard to forge): client IP (`cf-connecting-ip`), country,
ASN + organisation, TLS version, HTTP protocol, and the data centre (`colo`).
Claimed by the client (forgeable): `Referer`, `User-Agent`. Plus a timestamp,
the request path, and an optional `?lure=<token>` query parameter.

## Ignoring your own site

If the pixel also loads on the legitimate site, every normal visit would write a
row. Set `IGNORE_ORIGINS` in `wrangler.toml` to a comma-separated list of origins
(`"https://example.com,https://www.example.com"`); requests whose `Referer`
origin is in the list still get the pixel but are not logged. Requests with no
`Referer` are always logged. Because `Referer` is forgeable, this filter can only
hide hits, never add them: treat it as a volume control, not a security control.

## Setup

Prerequisites: a Cloudflare account with Workers enabled, and either `wrangler`
locally (Node 22+) or the CI path below.

1. **Install**
   ```
   npm install
   ```
2. **Create the database** (once) and note the returned id:
   ```
   npm run db:create
   ```
   Keep the placeholder `database_id` committed in `wrangler.toml`. CI fills in
   the real id from a repository variable (see below). For `--remote` commands
   or a deploy from your own machine, put the id in temporarily, and don't
   commit it.
3. **Create the table** — locally and remotely are separate databases:
   ```
   npm run db:migrate            # local dev DB
   npm run db:migrate:remote     # real Cloudflare DB
   ```
4. **Run locally**
   ```
   npm run dev
   ```
   `request.cf.*` fields are empty under plain `wrangler dev`; use
   `wrangler dev --remote` to see them.
5. **Deploy**
   ```
   npm run deploy
   ```

## Reading captured hits

The Worker has no read endpoint: every path serves the pixel and logs a row, so
capture data (IPs, user agents) is never exposed over HTTP. Query D1 directly,
either in the Cloudflare dashboard (D1 → Console) or with wrangler. For wrangler
on your own machine, copy `.env.example` to `.env` and fill in a read-only token
(CI does not use this file):

```
wrangler d1 execute aitm-canary-worker --remote --command "SELECT * FROM hits ORDER BY id DESC LIMIT 20"
```

## Deploying from GitHub (CI)

`.github/workflows/deploy.yml` deploys on push to `main`. Add these repository
secrets:

- `CLOUDFLARE_API_TOKEN` — scoped to **Workers Scripts: Edit** and **D1: Edit**
  only, never a global key.
- `CLOUDFLARE_ACCOUNT_ID`

And this repository variable (Settings → Secrets and variables → Actions →
Variables):

- `D1_DATABASE_ID` — the id from `npm run db:create`. Before running wrangler,
  CI writes it into `wrangler.toml` in place of the placeholder. The workflow
  fails early if it is unset.

## Notes

- Free-tier D1 has limited daily writes; keep write-heavy testing on the local DB.
- Consider a rate limit on the public endpoint so a loop cannot exhaust quota.
- The pixel is generated in code (43 bytes, built once per isolate), so there is
  no asset to host or fetch.

## Licence

MIT — see `LICENSE`.
