ALTER TABLE submissions ADD COLUMN status TEXT NOT NULL DEFAULT 'waiting';
-- The figures that count, as JSON, once a submission is verified.
ALTER TABLE submissions ADD COLUMN counted TEXT;
ALTER TABLE submissions ADD COLUMN decisions INTEGER NOT NULL DEFAULT 0;
-- Mixed into the fingerprint in the log. It is deleted with the submission, and then nobody can work the figures out.
ALTER TABLE submissions ADD COLUMN salt TEXT NOT NULL DEFAULT '';
-- Who is looking at it now, so that two people do not check the same one.
ALTER TABLE submissions ADD COLUMN claimed_by TEXT;
ALTER TABLE submissions ADD COLUMN claimed_until TEXT;
CREATE INDEX submissions_status ON submissions(tally_id, status, seq);
CREATE INDEX submissions_claimed ON submissions(tally_id, claimed_by) WHERE claimed_by IS NOT NULL;
-- One form has one result that counts.
CREATE UNIQUE INDEX submissions_one_verified ON submissions(tally_id, station_id, contest_id, stream)
  WHERE status = 'verified' AND contest_id IS NOT NULL;

CREATE TABLE decisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  reason TEXT,
  changes TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX decisions_submission ON decisions(submission_id, seq);

-- What the server read in the photos. Only results have one, and only when reading is switched on.
CREATE TABLE readings (
  submission_id TEXT PRIMARY KEY REFERENCES submissions(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'waiting',
  attempts INTEGER NOT NULL DEFAULT 0,
  tried_at TEXT,
  -- {field: number or null}
  figures TEXT,
  read_at TEXT
);
CREATE INDEX readings_waiting ON readings(tried_at) WHERE state = 'waiting';

-- Entries are written with the change they describe, and linked to the one before right after.
CREATE TABLE log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id TEXT NOT NULL,
  position INTEGER,
  at TEXT NOT NULL,
  user_id TEXT NOT NULL,
  tally_id TEXT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  previous_hash TEXT,
  hash TEXT,
  UNIQUE (team_id, position)
);
CREATE INDEX log_team ON log(team_id, id);
CREATE INDEX log_tally ON log(team_id, tally_id, id);
CREATE INDEX log_unlinked ON log(team_id, id) WHERE hash IS NULL;
CREATE TRIGGER log_cannot_change BEFORE UPDATE ON log
  WHEN old.hash IS NOT NULL OR new.id <> old.id OR new.team_id <> old.team_id OR new.at <> old.at OR new.user_id <> old.user_id
    OR new.tally_id IS NOT old.tally_id OR new.action <> old.action OR new.detail <> old.detail
BEGIN SELECT RAISE(ABORT, 'the log cannot be changed'); END;
CREATE TRIGGER log_cannot_be_deleted BEFORE DELETE ON log
BEGIN SELECT RAISE(ABORT, 'the log cannot be deleted'); END;
