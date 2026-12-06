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

## Setup (Cloudflare + GitHub Actions)

This is the intended path. Nothing needs to run on your machine: CI applies the
schema and deploys.

1. **Create the D1 database** in the Cloudflare dashboard (Storage & Databases →
   D1 → Create), named `aitm-canary-worker`, and copy its database id. (With
   Node available, `npx wrangler d1 create aitm-canary-worker` does the same.)
2. **Create an API token** scoped to **Account › Workers Scripts: Edit** and
   **Account › D1: Edit** only, never a global key. Note your account id from
   the dashboard.
3. **Add them to the GitHub repo** (Settings → Secrets and variables → Actions):
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `D1_DATABASE_ID`
     (the id from step 1). CI writes the id into
     `wrangler.toml` in place of the committed placeholder, and fails early if
     it is unset. As a secret it is masked in the public run logs. Keep the
     placeholder committed.
4. **Push to `main`**, or run the workflow manually. `.github/workflows/deploy.yml`
   applies any pending migrations to the remote database, then deploys.
5. **Check it works**: request `https://<name>.<your-subdomain>.workers.dev/test.gif`,
   where `<name>` is the `name` in `wrangler.toml`, then read the `hits` table
   (below).

## Reading captured hits

The Worker has no read endpoint: every path serves the pixel and logs a row, so
capture data (IPs, user agents) is never exposed over HTTP. Query D1 directly,
in the Cloudflare dashboard (D1 → your database → Console):

```
SELECT * FROM hits ORDER BY id DESC LIMIT 20;
```

Or with wrangler from your own machine (see Local development):

```
wrangler d1 execute aitm-canary-worker --remote --command "SELECT * FROM hits ORDER BY id DESC LIMIT 20"
```

## Local development (optional)

Needs Node 22+. The local dev database is separate from the remote one.

```
npm install
npm run db:migrate     # create the table in the local dev DB
npm run dev
```

`request.cf.*` fields are empty under plain `wrangler dev`; use
`wrangler dev --remote` to see them.

For `--remote` commands or a deploy from your own machine instead of CI: copy
`.env.example` to `.env` and fill in a token scoped to the task (read-only for
queries), and put the real `database_id` in `wrangler.toml` temporarily. Don't
commit it. Then `npm run db:migrate:remote` and `npm run deploy` work as CI does.

## Notes

- Free-tier D1 has limited daily writes; keep write-heavy testing on the local DB.
- Consider a rate limit on the public endpoint so a loop cannot exhaust quota.
- The pixel is generated in code (43 bytes, built once per isolate), so there is
  no asset to host or fetch.

## Licence

MIT — see `LICENSE`.
