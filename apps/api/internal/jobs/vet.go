package jobs

import (
	"context"
	"encoding/json"
	"fmt"

	"antares/api/internal/cache"
	"antares/api/internal/upstream"
)

// VetCandidate is a candidate to check. Index is its place in the scored rows.
type VetCandidate struct {
	Index  int                     `json:"index"`
	Inputs upstream.CheckCandidate `json:"inputs"`
}

// VetPayload is a vet job's request, stored as Job.Request. ModelRunID is the run whose scores
// chose the candidates.
type VetPayload struct {
	Target     TargetInfo     `json:"target"`
	TICID      int64          `json:"tic_id"`
	ModelRunID string         `json:"model_run_id"`
	Candidates []VetCandidate `json:"candidates"`
}

// VettedCandidate is one candidate's answer. Index is its place in the predictions of the analysis;
// the other values, with T0BJD as a full Julian date, let a reader confirm it is the same candidate.
type VettedCandidate struct {
	Index         int      `json:"index"`
	PeriodDays    float64  `json:"period_days"`
	T0BJD         float64  `json:"t0_bjd"`
	DurationHours *float64 `json:"duration_hours,omitempty"`
	Depth         *float64 `json:"depth,omitempty"`
	upstream.CandidateCheck
}

// VetResult is a vet job's output, also returned directly when every answer was saved. The Gaia
// fields are empty when there was nothing to check, and GaiaSourceID also when the star was not
// found in Gaia.
type VetResult struct {
	Target       TargetInfo        `json:"target"`
	Cached       bool              `json:"cached"`
	ModelRunID   string            `json:"model_run_id"`
	GaiaSourceID string            `json:"gaia_source_id,omitempty"`
	GaiaRelease  string            `json:"gaia_release,omitempty"`
	RulesVersion string            `json:"rules_version,omitempty"`
	Candidates   []VettedCandidate `json:"candidates"`
}

// NewVetResult joins the payload's candidates with their checks, which are in the same order.
func NewVetResult(p VetPayload, check upstream.StarCheck) VetResult {
	result := VetResult{
		Target: p.Target, ModelRunID: p.ModelRunID, GaiaSourceID: check.GaiaSourceID,
		GaiaRelease: check.Version.Release, RulesVersion: check.Version.Rules,
		Candidates: make([]VettedCandidate, len(p.Candidates)),
	}
	for i, c := range p.Candidates {
		result.Candidates[i] = VettedCandidate{
			Index: c.Index, PeriodDays: c.Inputs.PeriodDays, T0BJD: c.Inputs.T0BJD,
			DurationHours: c.Inputs.DurationHours, Depth: c.Inputs.Depth, CandidateCheck: check.Candidates[i],
		}
	}
	return result
}

// vet checks the candidates with Lesath and saves the answers. A failure saves nothing, so it can
// never be read back as an answer.
func (r *Runner) vet(ctx context.Context, e *execution, job Job) (VetResult, error) {
	var p VetPayload
	if err := json.Unmarshal(job.Request, &p); err != nil {
		return VetResult{}, fmt.Errorf("bad job payload: %w", err)
	}
	req := upstream.CheckRequest{TICID: p.TICID}
	for _, c := range p.Candidates {
		req.Candidates = append(req.Candidates, c.Inputs)
	}
	check, err := r.Lesath.Check(ctx, req, e.onProgress)
	if err != nil {
		return VetResult{}, &upstreamFailure{service: "Gaia check", err: err}
	}

	now := r.Clock()
	entries := make([]cache.GaiaCheck, len(req.Candidates))
	for i, inputs := range req.Candidates {
		entries[i] = cache.GaiaCheck{
			TICID: p.TICID, Inputs: inputs, Version: check.Version, GaiaSourceID: check.GaiaSourceID,
			Check: check.Candidates[i], CreatedAt: now,
		}
	}
	if err := r.GaiaChecks.Put(ctx, entries); err != nil {
		return VetResult{}, fmt.Errorf("save Gaia checks: %w", err)
	}
	return NewVetResult(p, check), nil
}
