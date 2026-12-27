package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"strconv"

	"antares/api/internal/cache"
	"antares/api/internal/jobs"
	"antares/api/internal/store"
	"antares/api/internal/upstream"
)

const (
	// tessEpoch turns the times in Shaula's TESS rows into full Julian dates.
	tessEpoch = 2457000
	// potential is Fang's label for a likely planet.
	potential = "POTENTIAL"
)

// VetOutcome is either a finished Result or a queued job; see Outcome.
type VetOutcome struct {
	Result   *jobs.VetResult
	Token    string
	Position int
}

// Vet checks the candidates Fang marked POTENTIAL in a saved analysis of a TESS star against Gaia.
// in must name the analysis as it was given to Analyze; ForceRefresh and StarID do not matter. With
// a FeaturesHash, an analysis that has been replaced since is KindNotFound. The candidates come from
// the saved scores, never from the client, and the scores do not change. It returns saved answers at
// once, or queues a vet job for the whole star if any is missing.
func (s *Service) Vet(ctx context.Context, in ExtractInput) (VetOutcome, error) {
	if in.UploadToken != "" {
		return VetOutcome{}, errf(KindInvalid, "uploaded light curves cannot be checked against Gaia")
	}
	payload, targetID, err := s.vetPayload(ctx, in)
	if err != nil {
		return VetOutcome{}, err
	}
	if len(payload.Candidates) == 0 {
		result := jobs.NewVetResult(payload, upstream.StarCheck{})
		return VetOutcome{Result: &result}, nil
	}

	version, err := s.gaiaVersion(ctx)
	if err != nil {
		return VetOutcome{}, err
	}
	if check, ok, err := s.savedCheck(ctx, payload, version); err != nil {
		return VetOutcome{}, errf(KindInternal, "saved Gaia checks: %v", err)
	} else if ok {
		result := jobs.NewVetResult(payload, check)
		result.Cached = true
		return VetOutcome{Result: &result}, nil
	}

	request, err := json.Marshal(payload)
	if err != nil {
		return VetOutcome{}, errf(KindInternal, "encode job: %v", err)
	}
	// The key covers the whole request, so only pages showing the same analysis share a job.
	sum := sha256.Sum256(request)
	out, err := s.queue(ctx, s.VetSched, jobs.NewJob{
		Kind:      jobs.KindVet,
		DedupeKey: dedupeKey(jobs.KindVet, targetID, hex.EncodeToString(sum[:]), version.Rules+"|"+version.Release, payload.ModelRunID),
		TargetID:  targetID, Request: request,
	}, nil)
	return VetOutcome{Token: out.Token, Position: out.Position}, err
}

// vetPayload finds the saved scores of the analysis in names and picks the candidates to check.
func (s *Service) vetPayload(ctx context.Context, in ExtractInput) (jobs.VetPayload, int64, error) {
	params, err := normaliseParams(in)
	if err != nil {
		return jobs.VetPayload{}, 0, err
	}
	if params.Mission != "TESS" {
		return jobs.VetPayload{}, 0, errf(KindUnprocessable, "the Gaia check covers TESS stars only")
	}
	version, ok := s.knownShaulaVersion()
	if !ok {
		return jobs.VetPayload{}, 0, errf(KindUnavailable, "the pipeline service has not been reached yet; try again shortly")
	}
	target, err := s.Resolve(ctx, ResolveInput{Query: in.Query, Mission: params.Mission, RA: in.RA, Dec: in.Dec})
	if err != nil {
		return jobs.VetPayload{}, 0, err
	}
	ticID, err := strconv.ParseInt(target.CatalogID, 10, 64)
	if err != nil || target.Catalog != "TIC" {
		return jobs.VetPayload{}, 0, errf(KindUnprocessable, "the Gaia check covers TESS stars only")
	}
	scores, err := s.savedScores(ctx, target, params, version, in)
	if err != nil {
		return jobs.VetPayload{}, 0, err
	}
	return jobs.VetPayload{
		Target: InfoOf(target), TICID: ticID, ModelRunID: scores.ModelRunID, Candidates: potentialCandidates(scores.Rows),
	}, target.ID, nil
}

// savedScores never extracts or scores. Fang is asked only for the newest run, when in.RunID is empty.
func (s *Service) savedScores(ctx context.Context, target store.Target, params cache.ExtractParams, version string, in ExtractInput) (cache.PredictionEntry, error) {
	features, ok, err := s.Features.Get(ctx, target.ID, params.Hash(), version, s.Clock())
	if err != nil {
		return cache.PredictionEntry{}, errf(KindInternal, "feature cache: %v", err)
	}
	if ok && in.FeaturesHash != "" && in.FeaturesHash != features.FeaturesHash {
		return cache.PredictionEntry{}, errf(KindNotFound, "the saved analysis of %s has been replaced; start it again with /analyze", target.DisplayName)
	}
	if ok {
		runID := in.RunID
		if runID == "" {
			run, err := s.pickRun(ctx, "")
			if err != nil {
				return cache.PredictionEntry{}, err
			}
			runID = run.RunID
		}
		scores, hit, err := s.Predictions.Get(ctx, features.FeaturesHash, runID)
		if err != nil {
			return cache.PredictionEntry{}, errf(KindInternal, "prediction cache: %v", err)
		}
		if hit {
			return scores, nil
		}
	}
	return cache.PredictionEntry{}, errf(KindNotFound, "%s has no saved analysis with these settings; start one with /analyze", target.DisplayName)
}

// potentialCandidates skips a candidate without a usable period or dip time, which nothing can be
// checked for.
func potentialCandidates(rows []map[string]any) []jobs.VetCandidate {
	out := []jobs.VetCandidate{}
	for i, row := range rows {
		period, t0 := number(row["period_days"]), number(row["t0"])
		if row["prediction"] != potential || period == nil || *period <= 0 || t0 == nil {
			continue
		}
		out = append(out, jobs.VetCandidate{Index: i, Inputs: upstream.CheckCandidate{
			PeriodDays: *period, T0BJD: *t0 + tessEpoch,
			DurationHours: number(row["duration_hours"]), Depth: number(row["depth_mean_per_transit"]),
		}})
	}
	return out
}

func number(value any) *float64 {
	if v, ok := value.(float64); ok && !math.IsNaN(v) && !math.IsInf(v, 0) {
		return &v
	}
	return nil
}

// savedCheck reports a hit only when every candidate has a saved answer.
func (s *Service) savedCheck(ctx context.Context, p jobs.VetPayload, version upstream.GaiaVersion) (upstream.StarCheck, bool, error) {
	check := upstream.StarCheck{Version: version}
	for _, c := range p.Candidates {
		saved, ok, err := s.GaiaChecks.Get(ctx, p.TICID, c.Inputs, version)
		if err != nil || !ok {
			return upstream.StarCheck{}, false, err
		}
		check.GaiaSourceID = saved.GaiaSourceID
		check.Candidates = append(check.Candidates, saved.Check)
	}
	return check, true, nil
}

// gaiaVersion returns the last known rules and release, asking Lesath only if it was never reached.
func (s *Service) gaiaVersion(ctx context.Context) (upstream.GaiaVersion, error) {
	known := func() upstream.GaiaVersion {
		s.mu.RLock()
		defer s.mu.RUnlock()
		return s.lesathVersion
	}
	if known().Rules == "" {
		s.RefreshLesath(ctx)
	}
	version := known()
	if version.Rules == "" {
		return version, errf(KindUnavailable, "the Gaia check service is unavailable; try again later")
	}
	return version, nil
}

// RefreshLesath asks Lesath which rules and Gaia release it uses. Lesath is optional: a failure
// keeps the last known version, is logged only when it starts and does not affect readiness.
func (s *Service) RefreshLesath(ctx context.Context) {
	if s.VersionTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, s.VersionTimeout)
		defer cancel()
	}
	version, err := s.Lesath.Version(ctx)

	s.mu.Lock()
	wasDown := s.lesathDown
	s.lesathDown = err != nil
	if err == nil {
		s.lesathVersion = version
	}
	s.mu.Unlock()
	switch {
	case err != nil && !wasDown:
		s.log().Warn("the Gaia check service is not reachable; analyses are not affected", "error", err)
	case err == nil && wasDown:
		s.log().Info("the Gaia check service is reachable again")
	}
}
