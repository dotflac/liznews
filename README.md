# liznews

A tiny link board for internet friends — a simple Hacker News clone.
Share links, upvote / downvote them, sort by new / top today / top this week.
No comments, no accounts, unlisted link only.

- **Frontend:** plain HTML/CSS/JS in `public/` — near-black background,
  dark teal neon highlights, muted dusty-rose pink for downvotes,
  subtle glow only, compact layout, slightly rounded corners,
  Iosevka throughout (loaded from the jsDelivr Fontsource CDN,
  [@fontsource/iosevka](https://fontsource.org/fonts/iosevka)),
  logo is neon up/down chevrons, footer reads “made by liz ♡”.
- **API:** Cloudflare Pages Functions in `functions/api/` (same logic as
  the standalone Worker in `src/index.js` — shared code in `functions/lib.js`).
- **Data:** Cloudflare D1 (SQLite). Schema in `migrations/0001_init.sql`.
- **Voting:** one vote per browser. The browser stores one stable id
  (`liznews:browser_id` in localStorage) and sends it as both
  `voter_id` and `poster_token`. The server enforces it: voting the
  other way flips the vote, voting the same way again removes it,
  net score can go negative (shown in pink). Posters can delete their
  own links from the same browser. Posting a URL already on the board
  is refused (409) — URLs are normalised first (lower-cased host,
  `www.` stripped, tracking params like `utm_*` / `fbclid` stripped,
  trailing slash stripped), so the same link with different utm tags
  still counts as a duplicate. The board starts empty.

## Project layout

```
liznews/
├── public/                 # static frontend (Pages output dir)
│   ├── index.html
│   ├── styles.css
│   └── app.js              # no bundled fonts — Iosevka loads from CDN
├── functions/
│   ├── lib.js              # shared API logic (canonical copy — Pages
│   │                       # Functions can only import from inside functions/)
│   └── api/
│       ├── posts.js                    # GET /api/posts, POST /api/posts
│       └── posts/[id]/[action].js     # POST /api/posts/:id/vote|delete
├── src/
│   ├── lib.js              # re-export shim of functions/lib.js
│   └── index.js            # standalone Worker alternative (see below)
├── migrations/
│   └── 0001_init.sql       # posts + votes tables
├── scripts/
│   └── smoke.test.mjs      # node:test smoke tests vs a fake D1
├── wrangler.toml           # Pages project "liznews" + D1 binding
└── package.json
```

## API

| Method | Route | Body / query |
|---|---|---|
| GET | `/api/posts?sort=new\|today\|week\|top&voter_id=…` | — |
| POST | `/api/posts` | `{ title, url, name?, voter_id, poster_token }` → 201, or 409 if the URL is already posted |
| POST | `/api/posts/:id/vote` | `{ voter_id, direction: 1 \| -1 }` → `{ myVote, score }` |
| POST | `/api/posts/:id/delete` | `{ poster_token }` → 403 unless you posted it from this browser |

Sorts: `new` = newest first; `today` = posted since start of today (UTC),
highest score first; `week` = posted in the last 7 days, highest score
first; `top` = highest score first, all time.

## Run locally

Prerequisites: Node 18+ and `wrangler` (`npm i -g wrangler`, or use `npx wrangler`).

```bash
cd liznews
npm install          # installs wrangler (no font files to bundle — Iosevka loads from CDN)
npm test             # smoke tests for the API logic (no Cloudflare account needed)

# Local dev server with a local D1 database:
npx wrangler d1 migrations apply liznews-db --local
npm run dev          # wrangler pages dev --d1=DB --local
# → http://localhost:8788 — post, vote, flip votes, delete, try the sorts.

Note (wrangler 4 local quirk, hit while building this): `wrangler d1
migrations apply --local` and `wrangler pages dev --d1=DB --local`
can use *different* local D1 files, so `pages dev` may start with an
empty database and answer `D1_ERROR: no such table: posts`. If that
happens, stop the dev server and apply `migrations/0001_init.sql`
to the local miniflare D1 file `pages dev` created, e.g.:
  sqlite3 .wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite \
    < migrations/0001_init.sql
then restart `pages dev`. This is a local-dev-only wrinkle — on
remote deploy, `wrangler d1 migrations apply liznews-db --remote`
targets the one real database, and Pages binds to it.
```

Note: `wrangler.toml` ships with a placeholder `database_id`
(`00000000-…`). Local dev (`--local`) ignores it; remote deploy needs
the real id from step 2 below.

## Create the D1 database

```bash
npx wrangler d1 create liznews-db
# Copy the database_id it prints into wrangler.toml
# (replace the 00000000-… placeholder).

npx wrangler d1 migrations apply liznews-db --remote   # creates posts + votes
# Or: npm run db:migrate:remote
```

## Deploy with wrangler (direct)

```bash
npx wrangler pages deploy public
# → https://liznews.pages.dev  (or your Pages subdomain)
```

That deploys `public/` plus `functions/` (the API) and binds the D1
database from `wrangler.toml`. Re-deploy after every change.

### Standalone Worker alternative

If you would rather deploy as a single Worker instead of Pages:

```bash
# in wrangler.toml: comment out pages_build_output_dir, uncomment
# main = "src/index.js" and the [assets] block (both are in the file).
npx wrangler deploy
# → https://liznews.<your-subdomain>.workers.dev
```

`src/index.js` serves the same `public/` files (Workers Static Assets)
and the same `/api/*` routes, using the same `src/lib.js` logic.

## Connect it to Cloudflare Pages via GitHub

This is the recommended flow — push to GitHub, Pages auto-deploys:

1. Push this repo to GitHub (e.g. `dotflac/liznews`).
2. In the Cloudflare dashboard: **Workers & Pages → Create → Pages →
   Connect to Git**. Pick the repo.
3. Build settings:
   - **Framework preset:** None
   - **Build command:** (leave empty — the frontend is plain static files)
   - **Build output directory:** `public`
   - **Root directory:** `/` (or the repo root, if the repo is only this project)
4. **Bindings:** add a D1 binding — variable name `DB`, database
   `liznews-db`. (Create the database first, step 2 above, and apply
   the migrations with `--remote`.)
5. Deploy. Cloudflare gives you `https://liznews.pages.dev`.
   Every push to the repo's main branch redeploys automatically.
6. Optional: in Pages → Custom domains, point a subdomain of your own
   domain at it (e.g. `news.scum.ltd`).

No secrets are needed in the repo: there is no auth, no API key, and
the D1 `database_id` in `wrangler.toml` is a public identifier, not a
credential. Keep it that way — don't commit Cloudflare API tokens.

## Taking it down / abuse

There is deliberately no moderation UI — it's a fun board for a small
circle, shared by unlisted link. If it gets abused, delete the Pages
project (or the Worker) in the Cloudflare dashboard, or just delete
the offending links via the D1 dashboard:
`DELETE FROM posts WHERE url LIKE '%…%';`
