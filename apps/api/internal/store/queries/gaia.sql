-- name: GetGaiaCheck :one
SELECT library_version, gaia_source_id, check_json, created_at FROM gaia_checks
WHERE tic_id = ? AND inputs_json = ? AND rules_version = ? AND gaia_release = ?;

-- name: PutGaiaCheck :exec
INSERT INTO gaia_checks
  (tic_id, inputs_json, rules_version, gaia_release, library_version, gaia_source_id, check_json, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (tic_id, inputs_json, rules_version, gaia_release) DO UPDATE SET
  library_version = excluded.library_version, gaia_source_id = excluded.gaia_source_id,
  check_json = excluded.check_json, created_at = excluded.created_at;
