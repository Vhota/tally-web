-- What the authorities published, apart from everything that is Vhota's own count.
CREATE TABLE official_uploads (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  tally_id TEXT NOT NULL REFERENCES tallies(id) ON DELETE CASCADE,
  contest_id TEXT NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  url TEXT,
  published_on TEXT NOT NULL,
  -- How many levels of areas name the place of a row. Null means that a row is a station.
  level INTEGER,
  places INTEGER NOT NULL,
  problems TEXT NOT NULL,
  problem_count INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  uploaded_at TEXT NOT NULL
);
CREATE INDEX official_uploads_contest ON official_uploads(contest_id, seq);
CREATE INDEX official_uploads_tally ON official_uploads(tally_id);

CREATE TABLE official_figures (
  upload INTEGER NOT NULL REFERENCES official_uploads(seq) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  -- Either a station, perhaps with a stream, or every area from first_area to last_area.
  station_id INTEGER,
  stream INTEGER,
  area_id INTEGER,
  first_area INTEGER,
  last_area INTEGER,
  -- A list: every candidate in ballot order, then valid, rejected and cast. Null means that the source does not say.
  figures TEXT NOT NULL,
  PRIMARY KEY (upload, position)
) WITHOUT ROWID;
CREATE INDEX official_figures_station ON official_figures(upload, station_id) WHERE station_id IS NOT NULL;

ALTER TABLE contests ADD COLUMN official_public INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER official_uploaded AFTER INSERT ON official_uploads
BEGIN UPDATE tallies SET revision = revision + 1 WHERE id = new.tally_id; END;
CREATE TRIGGER official_shown AFTER UPDATE OF official_public ON contests
BEGIN UPDATE tallies SET revision = revision + 1 WHERE id = new.tally_id; END;
