# Admin dashboard: session-based triage — design

Date: 2026-07-12

## Goal

Admins triage song submissions (and moderate comments) from `admin.html`,
authenticated by their normal Google login. Admin access is limited to:

- mladen.tasevski@gmail.com
- balinda.centar@gmail.com

## Current state

- Worker already has `/api/admin/pending|preview/:id|approve/:id|reject/:id`
  and `/api/admin/comments`, gated by a shared `X-Admin-Secret` header.
- `admin.html` is the old secret-based UI (paste secret + API base URL).
- Google OAuth + sessions exist; `users.is_admin` column exists but is never
  set and never checked.

## Design

### Worker (`worker/src/index.ts`, `worker/wrangler.toml`)

1. `ADMIN_EMAILS = "mladen.tasevski@gmail.com,balinda.centar@gmail.com"` in
   `[vars]` (public config, not a secret). Added to `Env`.
2. OAuth callback reads `email` + `email_verified` from the Google id_token.
   `is_admin = email_verified && email (case-insensitive) ∈ ADMIN_EMAILS`,
   written in the existing user upsert — so the flag is granted/refreshed/
   revoked automatically on every login. No migration (column exists; the
   session query already selects it).
3. `requireAdmin` accepts **either** a valid `X-Admin-Secret` (kept as
   break-glass/curl fallback) **or** a session whose user has `is_admin = 1`.
   Used by the five admin routes; the comment-delete admin path uses the same
   check.
4. `/api/me` additionally returns `is_admin`.

### Frontend

- `admin.html` (hand-editable; deploy.yml ships it as-is): drop the
  secret/API-base bar. On load, check `/api/me`: signed out → sign-in link;
  signed in, not admin → "Not authorized"; admin → auto-load pending queue +
  comments via same-origin fetches (session cookie rides along). All existing
  triage UI (preview, approve with optional filename, reject, delete comment)
  stays.
- The HTML file itself stays publicly fetchable — it is an empty shell; every
  data endpoint is gated server-side.
- `auth.js`: render an "Admin" link in `#authbox` only when `/api/me` says
  `is_admin`.

## Rollout

After deploy, both admins log out and back in once to pick up the flag
(existing sessions predate it).

## Verification

- Local `wrangler dev`: `/api/admin/pending` → 401 unauthenticated, → 200 with
  `X-Admin-Secret`.
- Page gates correctly for signed-out / non-admin / admin states.
