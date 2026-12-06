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
GitHub (source) ──manual run──▶ CI ──wrangler deploy──▶ Cloudflare edge (runs the Worker)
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

1. **Use a dedicated Cloudflare account** for the canary, not the one that hosts
   the site you are protecting. Workers and D1 token permissions apply to a
   whole account, so a dedicated account limits a leaked CI token to the canary.
   It also keeps the canary unlinked from your main site, and lets you pick a
   neutral `workers.dev` subdomain: the default is usually derived from your
   account name, and it appears in the public pixel URL. Choose the subdomain
   the first time you open Workers & Pages in the new account.
2. **Create the D1 database** in the Cloudflare dashboard (Storage & Databases →
   D1 → Create), named `aitm-canary-worker`, and copy its database id. (With
   Node available, `npx wrangler d1 create aitm-canary-worker` does the same.)
3. **Create an API token** scoped to **Account › Workers Scripts: Edit** and
   **Account › D1: Edit** only, never a global key, and limited to the
   dedicated account under Account Resources. Note its account id from the
   dashboard.
4. **Add them to the GitHub repo** (Settings → Secrets and variables → Actions):
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `D1_DATABASE_ID`
     (the id from step 2). CI writes the id into
     `wrangler.toml` in place of the committed placeholder, and fails early if
     it is unset. As a secret it is masked in the public run logs. Keep the
     placeholder committed.
5. **Run the workflow**: Actions → *Deploy Worker* → **Run workflow**. It runs
   only when started by hand, never on push, so commits and README edits do
   not redeploy. `.github/workflows/deploy.yml` applies any pending migrations
   to the remote database, then deploys.
6. **Check it works**: request `https://<name>.<your-subdomain>.workers.dev/test.gif`,
   where `<name>` is the `name` in `wrangler.toml`, then read the `hits` table
   (below).

## What gets created, and by what

| Thing | Created by | When |
|---|---|---|
| D1 database | You, in the dashboard (setup step 2) | Once, before the first run. The migration step fails if it is missing. |
| `workers.dev` subdomain | You, once per Cloudflare account (setup step 1) | Before the first deploy, if the account has never used Workers. Opening **Workers & Pages** in the dashboard prompts for it; CI cannot answer the prompt. |
| `hits` table | CI, *Apply migrations* step | First run. Later runs apply only new files in `migrations/`. D1 also gets a `d1_migrations` table to track them. |
| Worker | CI, *Deploy* step (`wrangler deploy`) | First run creates it, bound to the database as `env.DB`. Every later run updates it. |

The Worker code itself creates nothing: at runtime it only inserts rows.

## Naming, renaming and custom domains

Two names matter, and they have different audiences:

- **Worker name** (`name` in `wrangler.toml`) becomes the public hostname,
  `<name>.<your-subdomain>.workers.dev`. It ends up in the page source of every
  page that loads the pixel, so keep it neutral (`assets`, `img`, `static`). A
  descriptive name tells a phishing kit exactly what to strip.
- **Database name** (`aitm-canary-worker`) is only visible to you, so it can be
  descriptive.

**Renaming the Worker.** Change `name` in `wrangler.toml`, push, and run the workflow. Cloudflare
treats it as a new Worker: CI deploys it under the new name, bound to the same
database, so no data is lost. The old Worker is not removed; delete it in the
dashboard, and update any page that embeds the old URL.

**Renaming the database.** D1 databases cannot be renamed. Create a new one,
update the `D1_DATABASE_ID` secret, and change the name in all three places
that use it: `database_name` in `wrangler.toml`, the `db:*` scripts in
`package.json`, and the migration command in `.github/workflows/deploy.yml`.
Existing rows stay in the old database unless you export and import them.

**Using a custom domain.** If the domain's DNS is on Cloudflare, open the
Worker in the dashboard → **Settings → Domains & Routes → Add → Custom
domain** (for example `assets.example.com`); Cloudflare creates the DNS record
and certificate. You can then disable the `workers.dev` route on the same page,
which also stops your account subdomain appearing in URLs.

Dashboard changes are not permanent on their own: `wrangler deploy` applies
what `wrangler.toml` says, and with no routes configured it defaults to
re-enabling `workers.dev` on the next deploy. To keep the dashboard setup, add
`workers_dev = false` to `wrangler.toml`, or declare the domain there:

```toml
workers_dev = false
routes = [{ pattern = "assets.example.com", custom_domain = true }]
```

Committing a real hostname ties the repo to your site; if that matters, inject
it in CI from a secret, the same way as `D1_DATABASE_ID`.

**Same domain or a different one?** This is a detection trade-off, not just a
cosmetic one. AiTM kits proxy the target's own hostnames and rewrite headers
back to the real domain. A canary on a subdomain of the site it protects can be
pulled into the proxy: the request then comes from the kit's server (attacker
IP, not victim IP), and the `Referer` may be rewritten to the legitimate origin,
so the hit looks normal and the canary stays silent. A canary on an unrelated
domain (such as `workers.dev`) is less likely to be proxied, though it can
still be stripped. Test both if you are measuring detection.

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
