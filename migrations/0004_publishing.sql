-- Goes up whenever something changes that the public results depend on.
ALTER TABLE tallies ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
-- The site operator's reason for taking the public page down.
ALTER TABLE tallies ADD COLUMN suspended TEXT;
ALTER TABLE submissions ADD COLUMN verified_at TEXT;
UPDATE submissions SET verified_at = (SELECT max(at) FROM decisions WHERE submission_id = submissions.id) WHERE status = 'verified';
CREATE INDEX submissions_feed ON submissions(tally_id, contest_id, verified_at, seq) WHERE status = 'verified';

CREATE TRIGGER submission_added AFTER INSERT ON submissions
BEGIN UPDATE tallies SET revision = revision + 1 WHERE id = new.tally_id; END;
CREATE TRIGGER submission_decided AFTER UPDATE OF status, counted ON submissions
BEGIN UPDATE tallies SET revision = revision + 1 WHERE id = new.tally_id; END;
CREATE TRIGGER tally_renamed AFTER UPDATE OF name, country, election_date, status ON tallies
BEGIN UPDATE tallies SET revision = revision + 1 WHERE id = new.id; END;
CREATE TRIGGER team_renamed AFTER UPDATE OF name ON teams
BEGIN UPDATE tallies SET revision = revision + 1 WHERE team_id = new.id; END;

-- Finished answers for the public page, so that a crowd does not make the database add everything up again and again.
CREATE TABLE snapshots (
  tally_id TEXT NOT NULL REFERENCES tallies(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  -- Until then, someone is already working out a newer one.
  busy_until INTEGER NOT NULL,
  -- Compressed, because D1 refuses anything over 2 MB. Empty while the first one is being worked out.
  body TEXT NOT NULL,
  PRIMARY KEY (tally_id, key)
) WITHOUT ROWID;

CREATE TABLE reports (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  tally_id TEXT NOT NULL REFERENCES tallies(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX reports_tally ON reports(tally_id);
