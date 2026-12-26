CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  recovery_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Recent sign-in and registration attempts. The bucket is a keyed hash, so no address is stored.
CREATE TABLE attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX attempts_bucket ON attempts(bucket, at);
CREATE INDEX attempts_at ON attempts(at);

CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE members (
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'collector', 'checker')),
  joined_at TEXT NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX members_user ON members(user_id);

CREATE TABLE invitations (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('manager', 'collector', 'checker')),
  max_uses INTEGER NOT NULL,
  uses INTEGER NOT NULL DEFAULT 0 CHECK (uses <= max_uses),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX invitations_team ON invitations(team_id);

-- A set of areas and stations. Each tally and each template owns exactly one, so a copy is independent.
CREATE TABLE structures (
  id TEXT PRIMARY KEY,
  levels TEXT NOT NULL,
  station_count INTEGER NOT NULL DEFAULT 0
);

-- Areas are numbered depth first: everything inside an area has an id from its own id to last_id.
CREATE TABLE areas (
  structure_id TEXT NOT NULL REFERENCES structures(id) ON DELETE CASCADE,
  id INTEGER NOT NULL,
  last_id INTEGER NOT NULL,
  parent_id INTEGER,
  level INTEGER NOT NULL,
  name TEXT NOT NULL,
  station_count INTEGER NOT NULL,
  PRIMARY KEY (structure_id, id)
) WITHOUT ROWID;
CREATE INDEX areas_parent ON areas(structure_id, parent_id);

CREATE TABLE stations (
  structure_id TEXT NOT NULL REFERENCES structures(id) ON DELETE CASCADE,
  id INTEGER NOT NULL,
  area_id INTEGER NOT NULL,
  code TEXT NOT NULL,
  code_key TEXT NOT NULL,
  name TEXT NOT NULL,
  registered_voters INTEGER,
  latitude REAL,
  longitude REAL,
  streams INTEGER NOT NULL,
  PRIMARY KEY (structure_id, id),
  UNIQUE (structure_id, code_key)
) WITHOUT ROWID;
CREATE INDEX stations_area ON stations(structure_id, area_id);

CREATE TABLE tallies (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  structure_id TEXT NOT NULL UNIQUE REFERENCES structures(id),
  name TEXT NOT NULL,
  country TEXT NOT NULL,
  election_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'setup',
  visibility TEXT NOT NULL DEFAULT 'private',
  created_at TEXT NOT NULL
);
CREATE INDEX tallies_team ON tallies(team_id);

CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  structure_id TEXT NOT NULL UNIQUE REFERENCES structures(id),
  name TEXT NOT NULL,
  country TEXT NOT NULL,
  source TEXT NOT NULL,
  source_date TEXT NOT NULL,
  published_at TEXT NOT NULL
);
CREATE INDEX templates_country ON templates(country, published_at);

CREATE TABLE contests (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  tally_id TEXT NOT NULL REFERENCES tallies(id) ON DELETE CASCADE,
  area_id INTEGER,
  name TEXT NOT NULL
);
CREATE INDEX contests_tally ON contests(tally_id);

CREATE TABLE candidates (
  id TEXT PRIMARY KEY,
  contest_id TEXT NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  party TEXT
);
CREATE INDEX candidates_contest ON candidates(contest_id, position);

CREATE TABLE assignments (
  tally_id TEXT NOT NULL REFERENCES tallies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  station_id INTEGER NOT NULL,
  PRIMARY KEY (tally_id, user_id, station_id)
) WITHOUT ROWID;
CREATE INDEX assignments_station ON assignments(tally_id, station_id);
