# Email notifications — implementation plan (plan only, no code yet)

Design spec, 2026-07-12. Depends on the song-page v2 spec
(`2026-07-12-song-page-threads-votes-design.md`) shipping first — upvote
milestones need `comment_votes`, reply notifications need `parent_id`.

## Goal

Automated email when something happens to *your* stuff:

| # | Event | Recipient | Timing |
|---|---|---|---|
| 1 | New comment on a song you uploaded | uploader | immediate |
| 2 | Reply to your comment | parent commenter | immediate |
| 3 | Your comment reaches 5 / 10 / 25 / 50 upvotes (score) | commenter | immediate, once per threshold |
| 4 | Favorites/ratings on songs you uploaded | uploader | daily digest («3 нови омилени, 2 оценки») |

Rules that hold everywhere: never notify yourself (actor == recipient →
skip); respect per-user prefs and a global opt-out; every mail carries an
unsubscribe link and a `List-Unsubscribe` header; all sends are best-effort
(`ctx.waitUntil`, failures logged, never block or fail the API response).

The legacy uploader (`google_sub LIKE 'legacy:%'`) has no email — naturally
excluded, no special-casing needed beyond "no email → no send". This means
event 1/4 volume starts near zero (almost all songs are his) and grows with
real contributor uploads — which is fine.

## Provider: Cloudflare Email Service

Native Workers integration, DNS already on Cloudflare, no new vendor.

- Setup (maintainer, dashboard): enable Email Service for the zone, add the
  generated SPF/DKIM/DMARC DNS records, verify `noreply@pesnarka.mk` as
  sender.
- `worker/wrangler.toml`: the send-email binding (per current CF docs — the
  Workers `send_email` binding with `destination_address` unrestricted for
  transactional sending) + `[vars] MAIL_FROM = "noreply@pesnarka.mk"`.
- One helper wraps it: `sendMail(env, ctx, to, subject, html)` — builds a
  MIME message (subject + minimal HTML with text alternative), sends via the
  binding inside `ctx.waitUntil`, `console.error` on failure.
- **Fallback: Resend** if Email Service access/limits disappoint: same
  `sendMail` signature, one `fetch("https://api.resend.com/emails", …)` with
  a `RESEND_API_KEY` secret, DNS verification of the domain. Nothing outside
  the helper changes. Volume is tiny either way (well under any free tier).

Note: route handlers currently don't receive `ctx` — threading
`ExecutionContext` from `fetch()` into the `routes` handlers is a small
mechanical refactor included in E2.

## Schema — migration `0004_notifications.sql`

```sql
ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN email_opt_out INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN notify_comments INTEGER NOT NULL DEFAULT 1;  -- events 1 + 4
ALTER TABLE users ADD COLUMN notify_replies  INTEGER NOT NULL DEFAULT 1;  -- event 2
ALTER TABLE users ADD COLUMN notify_votes    INTEGER NOT NULL DEFAULT 1;  -- event 3

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL,              -- 'comment' | 'reply' | 'upvotes' | 'digest_activity'
  dedupe_key TEXT NOT NULL UNIQUE, -- e.g. 'comment:987', 'upvotes:comment:123:5', 'digest:42:2026-07-12'
  payload TEXT NOT NULL,           -- JSON: song id/title, comment id, actor name, threshold…
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);
CREATE INDEX idx_notifications_unsent ON notifications(sent_at) WHERE sent_at IS NULL;
```

- `users.email` is filled at **every login** from the id_token claims (the
  `email` claim is already requested and read for admin gating — currently
  discarded). Store only when `email_verified === true`. Users who never log
  in again simply get no mail until they do. No verification flow of our own.
- `notifications` is the outbox + dedupe in one: `INSERT OR IGNORE` on
  `dedupe_key` makes every trigger idempotent (vote flip-flops can't re-fire
  a threshold; the digest cron can't double-count).

## Trigger wiring (all `INSERT OR IGNORE` + immediate send where applicable)

- **`handlePostComment`**: after insert — top-level: notify the song's
  uploader (key `comment:<comment_id>`); reply: notify the parent comment's
  author (key `reply:<comment_id>`). Both: skip when recipient == actor,
  recipient email missing, opted out, or pref off. Send immediately.
- **`handleVote`**: after upsert, compute the comment's new score; for each
  threshold T in {5, 10, 25, 50} with `score >= T`, key
  `upvotes:comment:<id>:<T>` → notify the comment author. The UNIQUE key
  fires each threshold exactly once ever, even if the score oscillates.
- **`handleFavorite` / `handleRating`**: no send — rows land in the daily
  digest query instead (no outbox insert at event time; the cron derives
  counts). Cheapest correct thing: digest cron scans favorites/ratings
  `created_at > last 24h`, groups by uploader, one summary row per uploader
  (key `digest:<user_id>:<YYYY-MM-DD>`), sends.
- **Digest cron**: `[triggers] crons = ["0 17 * * *"]` (18–19:00 Skopje
  depending on DST) + a
  `scheduled` handler in the same Worker. Also retries any unsent immediate
  rows older than ~1h (crash recovery for lost `waitUntil`s).

## Unsubscribe + prefs

- Footer link in every mail: `https://pesnarka.mk/api/email/unsub?u=<id>&t=<token>`,
  `t = hex(HMAC-SHA256(UNSUB_SECRET, user_id))` (crypto.subtle, no deps;
  new secret via `wrangler secret put UNSUB_SECRET`). GET sets
  `email_opt_out = 1`, responds with a tiny confirmation page. Also sent as
  `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
  headers (POST variant flips the same flag) so Gmail's native unsubscribe
  works.
- Granular prefs: three checkboxes on `profile.html` when viewing yourself
  (`PUT /api/me/prefs`, session-gated). Ships last — opt-out alone is enough
  for launch.

## Mail content

Macedonian first, English second (site convention), minimal HTML, one CTA
link to `song.html?id=N`. Examples:

- «Нов коментар на „Јовано, Јованке“» — comment body excerpt, author name.
- «Одговор на вашиот коментар» — reply excerpt.
- «Вашиот коментар доби 10 гласови ▲».
- «Денешна активност на вашите песни» — digest table.

`From: pesnarka.mk <noreply@pesnarka.mk>`. All user text HTML-escaped with
the same `esc()` discipline as the site.

## Milestones (one branch + PR each)

- **E1 — store emails + opt-out**: migration 0004 (+ `schema.sql` mirror),
  save `email` at login, unsub endpoint + secret, `List-Unsubscribe` plumbing
  in the (still unused) `sendMail`. No mail sent yet. Verify: log in →
  `users.email` populated; unsub link flips the flag.
- **E2 — provider + immediate comment/reply mails**: Email Service DNS/binding
  (maintainer step), `sendMail`, `ctx` threading, triggers in
  `handlePostComment`. Verify: comment on a test-account-uploaded song →
  mail arrives; self-comment → nothing; opted-out → nothing.
- **E3 — upvote milestones**: trigger in `handleVote`. Verify: walk a comment
  to 5 ▲ → one mail; un/re-vote around 5 → no second mail.
- **E4 — daily digest + retry cron**: `scheduled` handler, cron trigger.
  Verify: favorite+rate test songs, `wrangler dev --test-scheduled` fires the
  digest once, dedupe key blocks a re-run same day.
- **E5 — prefs UI**: profile checkboxes + `PUT /api/me/prefs`.

## Risks / open items

- Email Service sender limits/eligibility for the zone — confirmed during E2
  setup; Resend fallback is pre-designed (helper-only swap).
- Deliverability: correct SPF/DKIM/DMARC from day one; keep volume low and
  transactional-only (it is).
- `waitUntil` sends can be lost on Worker crash — covered by the E4 retry
  sweep of unsent rows.
- Privacy: emails come from Google, stored only for sending; never exposed by
  any API response (assert: no SELECT that returns `email` reaches a public
  handler).
