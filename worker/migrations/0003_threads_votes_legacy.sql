-- One-level comment replies + reddit-style votes + source attribution.
-- parent_id nesting depth is enforced in the Worker (one level), not here,
-- so deeper threading later needs no schema change.

ALTER TABLE comments ADD COLUMN parent_id INTEGER REFERENCES comments(id);

CREATE TABLE comment_votes (
  user_id INTEGER NOT NULL REFERENCES users(id),
  comment_id INTEGER NOT NULL REFERENCES comments(id),
  value INTEGER NOT NULL CHECK (value IN (-1, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, comment_id)
);
CREATE INDEX idx_comment_votes_comment ON comment_votes(comment_id);

-- Credit all pre-existing uploads (everything except id 1348 «Dolce Cubana»)
-- to the source of the archive. 'legacy:' subs can never collide with real
-- Google subs (numeric), so nobody can ever log in as this user.
INSERT INTO users (google_sub, name)
VALUES ('legacy:pelister.org', 'Проф. д-р Георге Гоце Митревски (pelister.org)');

UPDATE songs
SET uploader_id = (SELECT id FROM users WHERE google_sub = 'legacy:pelister.org')
WHERE uploader_id IS NULL AND status = 'approved' AND id <> 1348;
