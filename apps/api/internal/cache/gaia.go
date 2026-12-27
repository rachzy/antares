package cache

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"antares/api/internal/db"
	"antares/api/internal/store"
	"antares/api/internal/upstream"
)

// GaiaCheck is the saved answer for one candidate of a TESS star.
type GaiaCheck struct {
	TICID        int64
	Inputs       upstream.CheckCandidate
	Version      upstream.GaiaVersion
	GaiaSourceID string
	Check        upstream.CandidateCheck
	CreatedAt    time.Time
}

// GaiaCheckCache is the gaia_checks table, keyed by the TIC number, the candidate's inputs, Lesath's
// rules and the Gaia release, so a change to any of them misses rather than serving an old answer.
type GaiaCheckCache struct{ DB *sql.DB }

// Get returns the saved answer for the key; version.Library is ignored. The bool reports a hit and
// a miss is not an error.
func (c GaiaCheckCache) Get(ctx context.Context, ticID int64, inputs upstream.CheckCandidate, version upstream.GaiaVersion) (GaiaCheck, bool, error) {
	key, err := json.Marshal(inputs)
	if err != nil {
		return GaiaCheck{}, false, err
	}
	row, err := db.New(c.DB).GetGaiaCheck(ctx, db.GetGaiaCheckParams{
		TicID: ticID, InputsJson: string(key), RulesVersion: version.Rules, GaiaRelease: version.Release,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return GaiaCheck{}, false, nil
	}
	if err != nil {
		return GaiaCheck{}, false, err
	}
	version.Library = row.LibraryVersion
	entry := GaiaCheck{TICID: ticID, Inputs: inputs, Version: version, GaiaSourceID: row.GaiaSourceID}
	if err := json.Unmarshal([]byte(row.CheckJson), &entry.Check); err != nil {
		return GaiaCheck{}, false, fmt.Errorf("decode saved Gaia check: %w", err)
	}
	entry.CreatedAt, _ = store.ParseTime(row.CreatedAt)
	return entry, true, nil
}

// Put saves all the entries or none, replacing those already saved.
func (c GaiaCheckCache) Put(ctx context.Context, entries []GaiaCheck) error {
	tx, err := c.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	q := db.New(tx)
	for _, e := range entries {
		key, err := json.Marshal(e.Inputs)
		if err != nil {
			return err
		}
		check, err := json.Marshal(e.Check)
		if err != nil {
			return err
		}
		if err := q.PutGaiaCheck(ctx, db.PutGaiaCheckParams{
			TicID: e.TICID, InputsJson: string(key), RulesVersion: e.Version.Rules, GaiaRelease: e.Version.Release,
			LibraryVersion: e.Version.Library, GaiaSourceID: e.GaiaSourceID, CheckJson: string(check),
			CreatedAt: store.FormatTime(e.CreatedAt),
		}); err != nil {
			return err
		}
	}
	return tx.Commit()
}
