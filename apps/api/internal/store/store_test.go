package store_test

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"antares/api/internal/store"
	"antares/api/internal/testdb"
)

func insertTarget(t *testing.T, db *sql.DB) int64 {
	t.Helper()
	res, err := db.Exec(`INSERT INTO targets (catalog, catalog_id, ra_deg, dec_deg, display_name, designation, created_at)
		VALUES ('KIC', '8120608', 298.65, 43.95, 'Kepler-186', 'KIC 8120608', ?)`, store.FormatTime(time.Now()))
	if err != nil {
		t.Fatal(err)
	}
	id, _ := res.LastInsertId()
	return id
}

func insertJob(db *sql.DB, id, key, state string, targetID int64) error {
	_, err := db.Exec(`INSERT INTO jobs (id, dedupe_key, kind, state, target_id, request_json, created_at)
		VALUES (?, ?, 'extract', ?, ?, '{}', ?)`, id, key, state, targetID, store.FormatTime(time.Now()))
	return err
}

func TestMigrateCreatesTheSchema(t *testing.T) {
	db := testdb.Open(t)
	for _, name := range []string{
		"targets", "target_aliases", "feature_cache", "prediction_cache",
		"jobs", "subscriptions", "job_milestones",
	} {
		var n int
		err := db.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, name).Scan(&n)
		if err != nil || n != 1 {
			t.Errorf("table %s: count=%d err=%v", name, n, err)
		}
	}
}

func TestMigrateIsIdempotent(t *testing.T) {
	db := testdb.Open(t)
	if err := store.Migrate(context.Background(), db); err != nil {
		t.Fatalf("second Migrate: %v", err)
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM schema_migrations`).Scan(&n); err != nil || n != 3 {
		t.Fatalf("schema_migrations rows = %d (err %v), want 3", n, err)
	}
}

// A database from before the Gaia check holds real analyses, which the upgrade must keep.
func TestMigrateUpgradesAFilledDatabase(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(filepath.Join(t.TempDir(), "old.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`)
	for _, name := range []string{"0001_init.sql", "0002_upload_jobs.sql"} {
		body, err := os.ReadFile(filepath.Join("migrations", name))
		if err != nil {
			t.Fatal(err)
		}
		exec(string(body))
		exec(`INSERT INTO schema_migrations VALUES (?, 'then')`, name)
	}
	target := insertTarget(t, db)
	if err := insertJob(db, "job", "key", "done", target); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO target_aliases VALUES ('kepler-186', 'KIC', ?)`, target)
	exec(`INSERT INTO feature_cache (target_id, params_hash, shaula_version, features_json, features_hash, created_at)
		VALUES (?, 'p', '1', '[{"period_days":3.5}]', 'h', 'then')`, target)
	exec(`INSERT INTO prediction_cache (features_hash, model_run_id, schema_version, predictions_json, target_id, created_at)
		VALUES ('h', 'run', 6, '[{"prediction":"POTENTIAL"}]', ?, 'then')`, target)
	exec(`INSERT INTO subscriptions VALUES ('token', 'job', 'then', 'later')`)
	exec(`INSERT INTO job_milestones VALUES ('job', 1, 'done', 'finished', 'then')`)

	dump := func() string {
		t.Helper()
		var all string
		for _, query := range []string{
			`SELECT display_name || created_at FROM targets`,
			`SELECT alias || target_id FROM target_aliases`,
			`SELECT id || state || target_id FROM jobs`,
			`SELECT features_json || features_hash || target_id FROM feature_cache`,
			`SELECT predictions_json || features_hash || model_run_id FROM prediction_cache`,
			`SELECT token_hash || job_id FROM subscriptions`,
			`SELECT job_id || message FROM job_milestones`,
		} {
			var row string
			if err := db.QueryRow(query).Scan(&row); err != nil {
				t.Fatalf("%s: %v", query, err)
			}
			all += row + "\n"
		}
		return all
	}
	before := dump()
	if err := store.Migrate(ctx, db); err != nil {
		t.Fatalf("upgrade: %v", err)
	}
	if after := dump(); after != before {
		t.Errorf("rows changed from\n%s\nto\n%s", before, after)
	}
	exec(`INSERT INTO gaia_checks (tic_id, inputs_json, rules_version, gaia_release, library_version, gaia_source_id, check_json, created_at)
		VALUES (1, '{}', '2', 'Gaia DR4', '0.1.0', '', '{}', 'now')`)
	if err := store.Migrate(ctx, db); err != nil {
		t.Errorf("second start: %v", err)
	}
}

func TestPragmasAreApplied(t *testing.T) {
	db := testdb.Open(t)
	for pragma, want := range map[string]string{
		"journal_mode": "wal",
		"foreign_keys": "1",
		"busy_timeout": "5000",
	} {
		var got string
		if err := db.QueryRow("PRAGMA " + pragma).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("PRAGMA %s = %q, want %q", pragma, got, want)
		}
	}
}

func TestForeignKeysAreEnforced(t *testing.T) {
	db := testdb.Open(t)
	_, err := db.Exec(`INSERT INTO subscriptions (token_hash, job_id, created_at, expires_at)
		VALUES ('h', 'no-such-job', 'x', 'y')`)
	if err == nil || !strings.Contains(strings.ToUpper(err.Error()), "FOREIGN KEY") {
		t.Fatalf("want a foreign key error, got %v", err)
	}
}

func TestOnlyOneActiveJobPerDedupeKey(t *testing.T) {
	db := testdb.Open(t)
	target := insertTarget(t, db)
	if err := insertJob(db, "a", "key", "queued", target); err != nil {
		t.Fatal(err)
	}
	if err := insertJob(db, "b", "key", "running", target); err == nil {
		t.Fatal("a second active job with the same key was accepted")
	}
	if _, err := db.Exec(`UPDATE jobs SET state = 'done' WHERE id = 'a'`); err != nil {
		t.Fatal(err)
	}
	if err := insertJob(db, "c", "key", "queued", target); err != nil {
		t.Fatalf("a new job after the first finished must be allowed: %v", err)
	}
}

func TestTimeLayoutSortsLexicographically(t *testing.T) {
	whole := time.Date(2026, 10, 7, 12, 0, 5, 0, time.UTC)
	fractional := whole.Add(500 * time.Millisecond)
	if !(store.FormatTime(whole) < store.FormatTime(fractional)) {
		t.Fatalf("%q must sort before %q", store.FormatTime(whole), store.FormatTime(fractional))
	}
	back, err := store.ParseTime(store.FormatTime(fractional))
	if err != nil || !back.Equal(fractional) {
		t.Fatalf("round trip = %v, %v", back, err)
	}
}
