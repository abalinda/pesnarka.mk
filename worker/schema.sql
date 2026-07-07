CREATE TABLE IF NOT EXISTS songs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  title_cyr TEXT NOT NULL,
  title_lat TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('approved', 'pending', 'rejected')),
  pending_key TEXT,
  contact TEXT,
  submitted_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_songs_status ON songs(status);
CREATE INDEX IF NOT EXISTS idx_songs_filename ON songs(filename);
CREATE UNIQUE INDEX IF NOT EXISTS idx_songs_pending_key ON songs(pending_key) WHERE pending_key IS NOT NULL;
