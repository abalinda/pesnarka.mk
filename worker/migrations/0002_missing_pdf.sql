-- Missing-PDF flag moves from a local pdf/ folder scan (stale since the R2
-- migration; invisible to CI builds) into the DB, so every build agrees.
-- The 12 files below are confirmed absent from R2 (and everywhere else).

ALTER TABLE songs ADD COLUMN missing_pdf INTEGER NOT NULL DEFAULT 0;

UPDATE songs SET missing_pdf = 1
WHERE status = 'approved' AND filename IN (
  '1600.pdf', '2843.pdf', '2848.pdf', '1745.pdf', '1816.pdf', '2398.pdf',
  '1864.pdf', '2939.pdf', '2493.pdf', '3088.pdf', '2567.pdf', '3167.pdf'
);
