# pesnimk → public alpha: community platform plan

## Context

pesnimk is currently a **static beta**: one self-contained `index.html` with ~1,350 Macedonian folk-song titles and instant Cyrillic/Latin search, plus `pdf/` holding 1,335 sheet-music PDFs (~149MB) from pelister.org. No backend, no DB, no accounts.

Goal: a **public alpha** — an open community archive of Macedonian music where anyone can create an account, upload sheet music (admin-approved), comment, favorite, rate, and curate collections. Bootstrapped, free-tier only, built to live forever.

## Decisions (locked with user)

| Area | Decision |
|------|----------|
| Hosting | Cloudflare Workers, Next.js (App Router) via OpenNext adapter |
| PDF storage | Cloudflare R2 (10GB free, zero egress) |
| Database | Turso (libSQL over HTTP) + Drizzle ORM |
| Auth | OAuth only: Google + GitHub, via better-auth |
| Existing corpus | Keep, prominent pelister.org attribution + takedown policy page |
| Uploads | PDF only, ≤10MB, metadata (Cyrillic title + auto-Latin, source, license grant; optional region), admin approval queue |
| Social (alpha) | Comments, favorites, public profiles, collections/songbooks, ratings |
| Roles | user / moderator / admin |

## Verified constraints (honest callouts)

- **Workers free plan = 3 MiB gzipped server bundle.** Only the server bundle counts (client JS/static served via Workers Assets, free). Baseline Next.js-on-OpenNext ≈ 1.2 MiB + better-auth + drizzle ≈ **1.6–1.9 MiB total → OK with ~1 MiB headroom**. Enforce a CI size gate (fail > 2.6 MiB); go/no-go checkpoint at end of M2. Contingency: static-export Next.js + small Hono API Worker.
- **better-auth on Workers**: works (Drizzle adapter, `nodejs_compat`). Gotchas: construct auth per-request (env bindings unavailable at module scope); default rate limiter is in-memory → use DB-backed storage.
- **Turso from Workers**: must use `drizzle-orm/libsql/web` (HTTP driver). Each query ≈ 20–60ms RTT → place primary in **Frankfurt**, use `db.batch()`, denormalize counters, enable better-auth `session.cookieCache`.
- **Other quotas**: fine. 100k req/day + edge caching on PDFs/index; 10ms CPU is enough (I/O wait doesn't count); R2 149MB seed ≪ 10GB.

## Project structure

Next.js app takes over **repo root**; legacy assets move to `legacy/` (gitignore `legacy/pdf/` once R2 is canonical):

```
app/                    # App Router pages
src/db/schema.ts        # Drizzle schema — everything derives from this
src/lib/translit.ts     # canon() ported verbatim from build_html.py:93-105
scripts/seed-songs.ts   # index.json → Turso
scripts/upload-r2.sh    # rclone bulk upload of legacy/pdf/
drizzle/                # generated migrations
wrangler.jsonc          # nodejs_compat, R2 binding, assets
open-next.config.ts
legacy/                 # index.html, index.json, build_html.py, download.sh, pages/, pdf/
```

## Data model (Drizzle, `src/db/schema.ts`)

- **user/session/account/verification** — per better-auth adapter; extend user with `username` (unique), `bio`, `role ('user'|'moderator'|'admin')`, `isBanned`
- **songs**: id, slug (unique; seed slugs suffixed `-NNNN` — duplicate titles exist, e.g. 0036 vs 1512), titleCyr, titleLat, searchKey (precomputed canon), region?, sourceAttribution?, r2Key, fileSize, status `('seed'|'pending'|'approved'|'rejected'|'removed')`, uploaderId?, licenseGranted, rejectionReason?, ratingSum/ratingCount/commentCount (denormalized), createdAt, approvedAt/By. Indexes: status, slug, uploaderId
- **comments**: songId, userId, body (≤2000), soft delete (deletedAt/By)
- **favorites**: (userId, songId) pk
- **ratings**: (userId, songId) pk, value 1–5
- **collections** + **collection_items**: slug w/ random suffix, isPublic, position
- **reports**: songId?/commentId?, kind ('takedown'|'spam'|…), works logged-out (reporterEmail), status
- **moderation_log**: actorId, action, target, detail
- **rate_limits**: key pk, count, windowStart (DB sliding window)

## Key mechanics

**Search** — keep the current instant-filter UX: `GET /api/songs-index` returns `{slug,titleCyr,titleLat,searchKey}` for seed+approved songs with `s-maxage=300, stale-while-revalidate` (CF edge absorbs traffic). Client filters using shared `canon()` from `src/lib/translit.ts` (Cyrillic→ASCII + digraph folding zh/sh/ch/gj/kj/lj/nj/dj/dz). No SQL LIKE needed at this scale.

**PDF serving** — Worker route `GET /pdf/[slug]` streaming from the R2 binding, `Content-Disposition: inline`, immutable cache headers. Worker-mediated (not public bucket) so pending/removed PDFs stay private and takedowns are instant. Viewing: native browser `<iframe>` + "Open ↗" fallback (iOS). **Skip pdf.js.**

**Upload flow** — through-the-Worker (10MB ≪ 100MB body limit; no presigned URLs). Form (file + Cyrillic title with auto-transliterated editable Latin + optional region/source + required license checkbox) → server: auth → rate limit (5/day) → size + MIME + magic bytes `%PDF-` → `env.PDFS.put('uploads/<ulid>.pdf')` → song row `status='pending'`. Admin `/admin/queue`: inline preview, approve (→ searchable after cache TTL, logged) or reject with reason (R2 object kept 30 days).

**Migration** — `scripts/seed-songs.ts`: read `legacy/index.json`, skip ~15 missing-PDF entries (mirror build_html.py check), compute searchKey+slug, insert `status='seed'`, attribution "George Mitrevski, pelister.org", batched ~100/insert. `rclone copy legacy/pdf/ r2:pesnimk-pdfs/pdf/ --transfers 16`. Verify: count R2 objects vs DB rows vs 1,335 + spot-check headers.

**Guardrails** — rate limits: comments 10/hr, uploads 5/day, ratings 60/hr, reports 5/day; ban flag short-circuits writes. Image-free design (initials avatars). Cache headers everywhere. CI bundle-size gate.

## Routes

`/` (search) · `/song/[slug]` (viewer, rating, favorite, add-to-collection, comments) · `/upload` · `/login` · `/me`, `/settings` · `/u/[username]` · `/c/[collectionSlug]` · `/admin/queue`, `/admin/reports`, `/admin/log` · `/about`, `/takedown` · API: `/api/auth/[...all]`, `/api/songs-index`, `/pdf/[slug]`

## Milestones (each independently shippable)

**M1 — Foundation + read-only parity**: scaffold create-next-app + @opennextjs/cloudflare; wrangler.jsonc; songs schema + migrations; Turso prod DB (Frankfurt); run seed + rclone; build `/`, `/song/[slug]`, `/pdf/[slug]`, `/api/songs-index`, `/about`; port canon() + current look. Record baseline bundle size. *Ship: current site's features + song detail pages on the new stack.*

**M2 — Auth + profiles**: better-auth (Google+GitHub, cookie cache, DB rate-limit storage); user extensions; `/login`, `/me`, `/settings`, `/u/[username]`; bootstrap admin by setting own row's role. **Bundle-size go/no-go checkpoint.**

**M3 — Uploads + moderation**: upload form + validation + R2 + pending rows; `/admin/queue`; moderation_log; status badges on profile.

**M4 — Comments + favorites + ratings + reports**: comment CRUD w/ soft delete; favorites toggle; ratings w/ denormalized aggregates; `/takedown` policy + report form; `/admin/reports`.

**M5 — Collections + polish + launch**: collections CRUD + share links; empty states, OG tags, MK/EN copy; final quota review; custom domain; redirect old GitHub Pages site; announce.

## Verification

- **Local**: `next dev` with `initOpenNextCloudflareForDev()` (miniflare R2 bindings); local libSQL `file:local.db` with seed subset.
- **Pre-deploy**: `opennextjs-cloudflare build && preview` — runs real workerd; test OAuth here (localhost callbacks registered with Google/GitHub).
- **Per-milestone smoke**: M1 search parity (`jovano`, `Јовано`, `ovcar`, digraph folding) + 10 random PDFs render; M2 both OAuth providers round-trip in preview and prod; M3 reject renamed non-PDF, 11MB file, unauthenticated upload; M4 rate limit trips at N+1, soft-deleted comment invisible; M5 collection visibility.
- **Prod**: deploy after every milestone (free); keep GitHub Pages up until M1 verified.

## Risk register

| Risk | Severity | Mitigation |
|---|---|---|
| 3 MiB gz bundle limit | High (verified real) | size CI gate, M2 checkpoint, Hono-split contingency |
| better-auth on workerd | Medium | per-request init, DB rate-limit storage, test in `preview` |
| Turso HTTP latency | Medium | Frankfurt primary, batching, denormalized counters, cookie cache |
| Copyright exposure | Medium | attribution, /takedown + reports, Worker-mediated PDFs = instant removal |

## Critical files

- `index.json` — seed source of truth
- `build_html.py:93-105` — canon() logic to port verbatim to `src/lib/translit.ts`
- `pdf/` — 1,335 PDFs → R2 via rclone
- `src/db/schema.ts` (new) — schema above
- `wrangler.jsonc` (new) — flags, bindings, size constraint
