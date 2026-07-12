-- Local-dev seed for the *local* D1 (wrangler --local). Never run remotely.
-- Sessions authenticate curl with:  Cookie: session=alicetoken  /  session=bobtoken
-- (rows below store sha256 of those literal tokens).
INSERT OR IGNORE INTO users (id, google_sub, name) VALUES
  (100, 'test:alice', 'Alice Test'),
  (101, 'test:bob', 'Bob Test');
INSERT OR IGNORE INTO sessions (token_hash, user_id, expires_at) VALUES
  ('eb0ef26a5114934960d4b5a84a83aa94c9e393b01437a578fb3fe26544f067a9', 100, datetime('now', '+30 days')),
  ('f0718d6796623630e988ce4a371e4fb865c52762e82667f4f12cdca94ab4b25e', 101, datetime('now', '+30 days'));
INSERT OR IGNORE INTO songs (id, filename, title_cyr, title_lat, status) VALUES
  (1, '0001.pdf', 'Јовано Јованке', 'Jovano Jovanke', 'approved'),
  (2, '0002.pdf', 'Билјана платно белеше', 'Biljana platno beleshe', 'approved'),
  (3, '1600.pdf', 'Песна без ноти', 'Pesna bez noti', 'approved'),
  (1348, '3372.pdf', 'Dolce Cubana', '', 'approved');
UPDATE songs SET missing_pdf = 1 WHERE id = 3;
