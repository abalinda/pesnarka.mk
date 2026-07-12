# Song page v2: preview + download, threaded comments, votes, source attribution

Design spec, 2026-07-12. Phase-1 social plan (M0–M4) is fully shipped; this
builds on it. Everything below follows the repo rules: templates +
`build_html.py` (never hand-edit generated HTML), migrations without
`BEGIN`/`COMMIT`, one branch + PR per milestone, no new dependencies.

## Goals

1. «Ноти» on the search page leads to the song page; the song page gets an
   inline PDF preview and a real download button (comments already live there).
2. Replies to comments (one level deep).
3. Reddit-style comment voting (▲/▼, score, toggle/switch).
4. Every pre-existing upload (all approved songs except id 1348 «Dolce
   Cubana») is credited to a legacy uploader user
   «Проф. д-р Георге Гоце Митревски (pelister.org)», shown with avatar on the
   song page, excluded from the leaderboard.

Email notifications are a separate plan-only spec:
`2026-07-12-email-notifications-design.md`.

## Milestone N1 — Search «Ноти» → song page; PDF preview + download

Branch: `feature/song-page-preview`.

### Search page (`build_html.py` template)

- Result-row «Ноти ↗» anchor: `href="${PDFDIR}${s.f}"` → `href="song.html?id=${s.i}"`,
  label «Ноти», no `target="_blank"` (in-site navigation now), keep the same
  `.open` styling. Guard: when `s.i` is absent fall back to the current PDF
  link. `нема` rows unchanged (title already links to the song page).

### Song page (`song.html.template`)

- Buttons row replaces the single «Ноти ↗» button:
  - **Отвори / Open ↗** — current behavior (`PDFDIR + s.f`, new tab).
  - **Преземи / Download** — `/api/song/<id>/download` (plain `<a>`, no JS).
  - Missing PDF (`s.f` null): keep the existing «Нотите не се достапни» state,
    no preview, no buttons.
- Preview: `<iframe class="pdfview" src="PDFDIR + s.f" loading="lazy">`
  (~75vh, `width:100%`, thin border) rendered **only when
  `navigator.pdfViewerEnabled === true`** — the standard signal that the
  browser renders PDFs inline. Desktop gets the preview; Android/iOS (no
  inline viewer) get buttons only — no broken grey box, no pdf.js dependency.

### Worker — `GET /api/song/:id/download`

- Route regex `/^\/api\/song\/(\d+)\/download$/`.
- Look up `filename, title_cyr, missing_pdf` for the approved song; 404 when
  absent or `missing_pdf = 1`.
- `env.BUCKET.get("public/" + filename)` (binding exists); 404 when the object
  is missing.
- Stream the body with:
  - `Content-Type: application/pdf`
  - `Content-Disposition: attachment; filename="NNNN.pdf"; filename*=UTF-8''<RFC 5987-encoded title_cyr>.pdf`
    (ASCII fallback = the R2 filename; the Cyrillic title is what users see).
  - `Cache-Control: public, max-age=86400`.
- No auth. Bytes flow through the Worker only on explicit download clicks —
  free-tier noise. Why a proxy at all: the `download` attribute is ignored
  cross-origin (`pdf.pesnarka.mk` vs `pesnarka.mk`), so a same-origin endpoint
  with `Content-Disposition: attachment` is the only real download button.

### Fold-in fix: song page vs `missing_pdf`

`handleSong` currently ignores `songs.missing_pdf`, so the 12 missing-PDF
songs render a «Ноти ↗» that 404s. Fix: add `missing_pdf` to the SELECT and
return `f: null` when set — the template's existing `!s.f` branch does the
rest. The download endpoint 404s for the same rows.

## Milestone N2 — Replies + votes + legacy uploader (one migration)

Branch: `feature/comment-threads-votes`.

### Migration `worker/migrations/0003_threads_votes_legacy.sql`

```sql
ALTER TABLE comments ADD COLUMN parent_id INTEGER REFERENCES comments(id);

CREATE TABLE comment_votes (
  user_id INTEGER NOT NULL REFERENCES users(id),
  comment_id INTEGER NOT NULL REFERENCES comments(id),
  value INTEGER NOT NULL CHECK (value IN (-1, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, comment_id)
);
CREATE INDEX idx_comment_votes_comment ON comment_votes(comment_id);

INSERT INTO users (google_sub, name)
VALUES ('legacy:pelister.org', 'Проф. д-р Георге Гоце Митревски (pelister.org)');

UPDATE songs
SET uploader_id = (SELECT id FROM users WHERE google_sub = 'legacy:pelister.org')
WHERE uploader_id IS NULL AND status = 'approved' AND id <> 1348;
```

No `BEGIN`/`COMMIT`. Mirror the schema statements (not the data backfill) in
`worker/schema.sql`. Apply `--local` first, `--remote` at deploy.

Notes:
- `google_sub` is `NOT NULL UNIQUE`; real Google subs are numeric, so
  `legacy:` can never collide and nobody can log in as this user.
- Id 1348 = «Dolce Cubana» (`3372.pdf`), the only non-pelister upload; the
  `uploader_id IS NULL` guard also protects any signed-in submissions that
  land between now and the migration run.
- One reply level: enforced in the API, not the schema — the column supports
  deeper nesting later without another migration.

### API changes

**`POST /api/song/:id/comments`** — accepts optional `parent_id`:
- When present: parent must exist, belong to the same song, be non-deleted,
  and itself have `parent_id IS NULL` (one level) → else 400. Clients reply
  to a reply by targeting its top-level parent.
- Same 10/hour rate limit covers replies. Response gains `parent_id`,
  `score: 0`, `my_vote: 0`.

**`PUT /api/comments/:id/vote`** — new; session required (401 otherwise):
- JSON `{value: 1 | -1 | 0}`; anything else → 400.
- Comment must exist and be non-deleted → 404.
- `0`: `DELETE FROM comment_votes WHERE user_id = ? AND comment_id = ?`;
  else upsert (`ON CONFLICT(user_id, comment_id) DO UPDATE SET value = excluded.value`).
- Returns `{score, my_vote}` (`score` = `COALESCE(SUM(value), 0)` for the
  comment). Reddit toggle/switch semantics are client-side: click ▲ when
  already ▲ → send 0; ▲ when ▼ → send 1. Self-votes allowed (no special
  case — reddit behavior). No vote rate limit (session-gated writes of one
  row; add the COUNT-style limit later if abused).

**`GET /api/song/:id`** — comments query becomes (replacing the current one in
the batch):

```sql
SELECT c.id, c.parent_id, c.body, c.created_at, c.deleted_at,
       u.id AS user_id, u.name, u.avatar_url,
       COALESCE(SUM(v.value), 0) AS score
FROM comments c
JOIN users u ON u.id = c.user_id
LEFT JOIN comment_votes v ON v.comment_id = c.id
WHERE c.song_id = ?
GROUP BY c.id
ORDER BY c.created_at ASC
LIMIT 500
```

Post-processing in the handler (comment counts are small):
- Drop deleted comments, **except** deleted top-level comments that still
  have live replies → emit a tombstone: `{id, parent_id: null, deleted: true,
  score, created_at}` (no `body`, no `user`; `created_at` kept so score-tie
  ordering stays stable).
- When signed in, second batch query
  `SELECT comment_id, value FROM comment_votes v JOIN comments c ON c.id = v.comment_id
   WHERE v.user_id = ? AND c.song_id = ?` → stamp `my_vote` per comment
  (0 default).
- Song SELECT gains `u.avatar_url AS uploader_avatar` and `s.missing_pdf`;
  response `uploader` becomes `{id, name, avatar_url}`, `f` nulled when
  `missing_pdf = 1` (see N1 fold-in).
- Response comments stay a **flat array** (now with `parent_id`, `score`,
  `my_vote`, optional `deleted`); the client builds the two-level tree.

**`GET /api/leaderboard`** — add `AND u.google_sub NOT LIKE 'legacy:%'` to the
WHERE. Profile pages (`/api/users/:id`) intentionally still work for legacy
users.

**`GET /api/admin/comments`** — include `parent_id` in the SELECT (display
nicety, no behavior change).

### Song page UI (`song.html.template`)

- **Uploader line**: avatar (26px circle; `avatar_url` img or the existing
  letter-placeholder pattern — «П» for the legacy user) + linked name.
- **Comment tree**: client groups the flat array by `parent_id`. Top-level
  sorted by `score` DESC, ties oldest-first; replies chronological under
  their parent, indented (`margin-left` + lighter left border).
- **Vote rail** per comment (top-level and replies): ▲ score ▼, vertical,
  left of the avatar. Own vote highlighted (▲ accent red / ▼ a muted blue).
  Signed-out click → `/api/auth/login` (same pattern as stars). Optimistic
  update from the endpoint's `{score, my_vote}` response.
- **Одговори / Reply** button on every non-deleted comment when signed in;
  opens one inline textarea under the thread (reply to a reply targets the
  top-level parent). POSTs with `parent_id`; on 201 appends to the thread.
- **Tombstones**: «[избришан коментар]» muted, vote rail hidden, replies
  rendered normally beneath.
- **Delete**: unchanged (own comments; now also own replies). After deleting
  a parent with live replies the client re-renders it as a tombstone.
- All user text still goes through `esc()`.

## Endpoint summary (new/changed)

| Method | Path | Auth | Change |
|---|---|---|---|
| GET | /api/song/:id/download | — | new; R2 proxy, attachment headers |
| GET | /api/song/:id | optional | +parent_id/score/my_vote per comment, +uploader.avatar_url, f nulled when missing_pdf, tombstones |
| POST | /api/song/:id/comments | session | +optional parent_id (one level) |
| PUT | /api/comments/:id/vote | session | new; {value: 1\|-1\|0} |
| GET | /api/leaderboard | — | excludes legacy:% users |
| GET | /api/admin/comments | admin | +parent_id |

## Out of scope

Email notifications (separate spec). Deeper nesting. Vote-based ranking
anywhere outside the song page. Editing comments. Pagination past the
LIMIT 500 (revisit if any song approaches it).

## Verification (per milestone, before merge)

- `python3 build_html.py` clean; generated pages carry the changes.
- Local: `npx wrangler d1 execute pesnimk-songs --local --file=migrations/0003_threads_votes_legacy.sql`,
  `npm run dev`, then:
  - Search row «Ноти» → song page; preview iframe on desktop; download saves
    a file named after the Cyrillic title (`curl -sI .../api/song/1/download`
    shows `Content-Disposition: attachment`).
  - Missing-PDF song (e.g. filename `1600.pdf`) → «нема» state, download 404s.
  - Reply round-trip; reply-to-reply lands under the top-level parent;
    `parent_id` pointing at a reply → 400; other song's comment → 400.
  - Vote: ▲ → score+1; ▲ again → back; ▲ then ▼ → net switch; one row per
    (user, comment) in `comment_votes`; unsigned vote → 401.
  - Delete a parent with a reply → tombstone, reply survives.
  - Legacy backfill: `SELECT COUNT(*) FROM songs WHERE uploader_id IS NULL AND status='approved'`
    → 1 (only id 1348); song page shows «Прикачил: Проф. д-р …» with «П»
    placeholder; leaderboard omits him; his profile lists the uploads.
- Live after merge+deploy: apply migration `--remote`, `curl /api/health`,
  smoke the same flows, `bash scripts/verify_pdfs.sh`.
