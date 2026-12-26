CREATE TABLE submissions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  tally_id TEXT NOT NULL REFERENCES tallies(id) ON DELETE CASCADE,
  -- Results outlive the sender's place in the team. Accounts are never deleted.
  user_id TEXT NOT NULL REFERENCES users(id),
  station_id INTEGER NOT NULL,
  -- Both are null for a report about the whole station.
  contest_id TEXT REFERENCES contests(id),
  stream INTEGER,
  kind TEXT NOT NULL,
  -- {candidateId: votes}, or null when there are no figures.
  votes TEXT,
  valid INTEGER,
  rejected INTEGER,
  cast_votes INTEGER,
  note TEXT,
  distance INTEGER,
  -- The checks that depend on this submission alone, as a JSON list.
  flags TEXT NOT NULL,
  captured_at TEXT,
  received_at TEXT NOT NULL
);
CREATE INDEX submissions_newest ON submissions(tally_id, seq);
CREATE INDEX submissions_station ON submissions(tally_id, station_id);
CREATE INDEX submissions_contest ON submissions(contest_id);
CREATE INDEX submissions_user ON submissions(user_id, tally_id);

CREATE TABLE photos (
  id TEXT PRIMARY KEY,
  tally_id TEXT NOT NULL REFERENCES tallies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  submission_id TEXT REFERENCES submissions(id) ON DELETE CASCADE,
  position INTEGER,
  storage_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  source TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX photos_submission ON photos(submission_id);
CREATE INDEX photos_waiting ON photos(tally_id, user_id) WHERE submission_id IS NULL;
CREATE INDEX photos_sha256 ON photos(tally_id, sha256);
CREATE INDEX photos_source ON photos(tally_id, source);

-- Deleting a photo's row, in whatever way, leaves a note to delete its file too.
CREATE TABLE photo_trash (storage_key TEXT PRIMARY KEY, delete_after TEXT NOT NULL) WITHOUT ROWID;
CREATE TRIGGER photo_deleted AFTER DELETE ON photos BEGIN
  INSERT OR IGNORE INTO photo_trash (storage_key, delete_after) VALUES (old.storage_key, '');
END;
