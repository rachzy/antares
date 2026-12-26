package fake

import (
	"context"
	"sync"

	"antares/api/internal/upstream"
)

var _ upstream.Lesath = (*Lesath)(nil)

// DefaultGaiaVersion is what the fake Lesath reports.
func DefaultGaiaVersion() upstream.GaiaVersion {
	return upstream.GaiaVersion{Library: "0.1.0", Rules: "2", Release: "Gaia DR4"}
}

// Lesath is a fake upstream.Lesath; it is safe for concurrent use. A nil CheckFn selects
// DefaultCheck.
type Lesath struct {
	CheckFn func(ctx context.Context, req upstream.CheckRequest, onProgress func(upstream.Progress)) (upstream.StarCheck, error)

	mu         sync.Mutex
	versionErr error
	requests   []upstream.CheckRequest
}

// DefaultCheck reports one stage and warns about every candidate.
func DefaultCheck(_ context.Context, req upstream.CheckRequest, onProgress func(upstream.Progress)) (upstream.StarCheck, error) {
	onProgress(upstream.Progress{Stage: "gaia", Message: "Asking Gaia"})
	out := upstream.StarCheck{GaiaSourceID: "4611686018427387905", Version: DefaultGaiaVersion()}
	for range req.Candidates {
		clear := upstream.CheckResult{Answer: upstream.AnswerNothingFound, Reason: "no sign", Numbers: map[string]any{}}
		out.Candidates = append(out.Candidates, upstream.CandidateCheck{
			Answer: upstream.AnswerWarning, Orbit: clear, Neighbour: clear,
			Swing: upstream.CheckResult{Answer: upstream.AnswerWarning, Reason: "large swing", Numbers: map[string]any{"swing_km_s": 6.5}},
		})
	}
	return out, nil
}

// SetVersionErr makes Version fail with err, or succeed again when err is nil.
func (f *Lesath) SetVersionErr(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.versionErr = err
}

// Version returns the error set by SetVersionErr, otherwise DefaultGaiaVersion.
func (f *Lesath) Version(context.Context) (upstream.GaiaVersion, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.versionErr != nil {
		return upstream.GaiaVersion{}, f.versionErr
	}
	return DefaultGaiaVersion(), nil
}

// Check records req and delegates to CheckFn or DefaultCheck.
func (f *Lesath) Check(ctx context.Context, req upstream.CheckRequest, onProgress func(upstream.Progress)) (upstream.StarCheck, error) {
	f.mu.Lock()
	f.requests = append(f.requests, req)
	f.mu.Unlock()
	if f.CheckFn != nil {
		return f.CheckFn(ctx, req, onProgress)
	}
	return DefaultCheck(ctx, req, onProgress)
}

// Requests returns a copy of the requests Check received, in order.
func (f *Lesath) Requests() []upstream.CheckRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]upstream.CheckRequest(nil), f.requests...)
}
