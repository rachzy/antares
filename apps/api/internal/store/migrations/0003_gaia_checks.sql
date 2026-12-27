CREATE TABLE gaia_checks (
  id              INTEGER PRIMARY KEY,
  tic_id          INTEGER NOT NULL,
  inputs_json     TEXT NOT NULL,
  rules_version   TEXT NOT NULL,
  gaia_release    TEXT NOT NULL,
  library_version TEXT NOT NULL,
  gaia_source_id  TEXT NOT NULL,
  check_json      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  UNIQUE (tic_id, inputs_json, rules_version, gaia_release)
);
