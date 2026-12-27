package service_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"antares/api/internal/cache"
	"antares/api/internal/jobs"
	"antares/api/internal/service"
	"antares/api/internal/upstream"
	"antares/api/internal/upstream/fake"
)

var down = &upstream.Error{Kind: upstream.KindUnavailable, Message: "connection refused"}

func tessStar(e *env) {
	e.shaula.ResolveFn = func(_ context.Context, req upstream.ResolveRequest) (upstream.Resolved, error) {
		return upstream.Resolved{Catalog: "TIC", CatalogID: "1", RA: 10, Dec: 10, DisplayName: "Star", Designation: "TIC 1"}, nil
	}
	e.fang.PredictFn = func(_ context.Context, req upstream.PredictRequest) (upstream.Prediction, error) {
		rows := make([]map[string]any, len(req.Rows))
		for i, row := range req.Rows {
			rows[i] = map[string]any{}
			for k, v := range row {
				rows[i][k] = v
			}
			rows[i]["prediction"] = row["want"]
		}
		return upstream.Prediction{Rows: rows, ModelRunID: req.RunID, SchemaVersion: 1}, nil
	}
}

func candidate(period, t0 any, prediction string) map[string]any {
	return map[string]any{"period_days": period, "t0": t0, "duration_hours": 2.5, "depth_mean_per_transit": 0.01, "want": prediction}
}

// analyzed saves the rows as the star's features and scores them, as /analyze does.
func (e *env) analyzed(t *testing.T, rows ...map[string]any) service.ExtractInput {
	t.Helper()
	ctx := context.Background()
	in := service.ExtractInput{Query: "Star", Mission: "TESS"}
	target, err := e.svc.Resolve(ctx, service.ResolveInput{Query: in.Query, Mission: in.Mission})
	if err != nil {
		t.Fatal(err)
	}
	if err := e.svc.Features.Put(ctx, cache.FeatureEntry{
		TargetID: target.ID, ParamsHash: cache.ExtractParams{Mission: "TESS", SigmaClip: 5}.Hash(),
		ShaulaVersion: "0.0.1a0", Rows: rows, CreatedAt: time.Now(),
	}); err != nil {
		t.Fatal(err)
	}
	if out, err := e.svc.Analyze(ctx, in); err != nil || out.Result == nil {
		t.Fatalf("Analyze = %+v, %v", out, err)
	}
	return in
}

func (e *env) vetPayload(t *testing.T) jobs.VetPayload {
	t.Helper()
	select {
	case id := <-e.vetStarted:
		job, err := e.svc.Jobs.Get(context.Background(), id)
		if err != nil || job.Kind != jobs.KindVet {
			t.Fatalf("job = %+v, %v", job, err)
		}
		var p jobs.VetPayload
		if err := json.Unmarshal(job.Request, &p); err != nil {
			t.Fatal(err)
		}
		return p
	case <-time.After(2 * time.Second):
		t.Fatal("no vet job started")
		return jobs.VetPayload{}
	}
}

func TestVetChecksOnlyThePotentialCandidatesFromTheSavedScores(t *testing.T) {
	e := newEnv(t, tessStar)
	in := e.analyzed(t,
		candidate(3.5, 1765.4, "POTENTIAL"), candidate(5.0, 1700.0, "UNLIKELY"), candidate(8.25, 1770.1, "POTENTIAL"))

	out, err := e.svc.Vet(context.Background(), in)
	if err != nil || out.Result != nil || out.Token == "" {
		t.Fatalf("Vet = %+v, %v; want a queued job", out, err)
	}
	p := e.vetPayload(t)
	if p.TICID != 1 || p.ModelRunID != fake.DefaultRun().RunID || len(p.Candidates) != 2 {
		t.Fatalf("payload = %+v", p)
	}
	first, second := p.Candidates[0], p.Candidates[1]
	if first.Index != 0 || second.Index != 2 || second.Inputs.PeriodDays != 8.25 {
		t.Errorf("candidates = %+v", p.Candidates)
	}
	if first.Inputs.T0BJD != 2458765.4 {
		t.Errorf("t0 = %v; want Shaula's TESS time as a full Julian date", first.Inputs.T0BJD)
	}
	if *first.Inputs.DurationHours != 2.5 || *first.Inputs.Depth != 0.01 || first.Inputs.PeriodErrorDays != nil {
		t.Errorf("inputs = %+v", first.Inputs)
	}
}

func TestVetLeavesUnknownValuesOut(t *testing.T) {
	e := newEnv(t, tessStar)
	unknown := candidate(3.5, 1765.4, "POTENTIAL")
	unknown["duration_hours"] = nil
	delete(unknown, "depth_mean_per_transit")
	in := e.analyzed(t, unknown, candidate(4.0, nil, "POTENTIAL"), candidate(0.0, 1700.0, "POTENTIAL"))
	if _, err := e.svc.Vet(context.Background(), in); err != nil {
		t.Fatal(err)
	}
	p := e.vetPayload(t)
	if len(p.Candidates) != 1 {
		t.Fatalf("candidates = %+v; one without a period or a dip time cannot be checked", p.Candidates)
	}
	if got := p.Candidates[0].Inputs; got.DurationHours != nil || got.Depth != nil {
		t.Errorf("inputs = %+v", got)
	}
}

func TestVetWithNothingToCheckIsDoneWithoutLesath(t *testing.T) {
	e := newEnv(t, func(e *env) { tessStar(e); e.lesath.SetVersionErr(down) })
	in := e.analyzed(t, candidate(3.5, 1765.4, "UNLIKELY"))
	out, err := e.svc.Vet(context.Background(), in)
	if err != nil || out.Result == nil || out.Result.Candidates == nil || len(out.Result.Candidates) != 0 {
		t.Fatalf("Vet = %+v, %v; want an empty result", out, err)
	}
}

func (e *env) save(t *testing.T, period, t0 float64) {
	t.Helper()
	duration, depth := 2.5, 0.01
	if err := e.svc.GaiaChecks.Put(context.Background(), []cache.GaiaCheck{{
		TICID: 1, Version: fake.DefaultGaiaVersion(), GaiaSourceID: "4611686018427387905", CreatedAt: time.Now(),
		Inputs: upstream.CheckCandidate{PeriodDays: period, T0BJD: t0, DurationHours: &duration, Depth: &depth},
		Check:  upstream.CandidateCheck{Answer: upstream.AnswerWarning},
	}}); err != nil {
		t.Fatal(err)
	}
}

func TestVetServesSavedAnswersWithoutAJob(t *testing.T) {
	e := newEnv(t, tessStar)
	in := e.analyzed(t, candidate(5.0, 1700.0, "UNLIKELY"), candidate(3.5, 1765.4, "POTENTIAL"))
	e.save(t, 3.5, 2458765.4)

	// Lesath going down after it was reached must not take the saved answers away.
	e.svc.RefreshLesath(context.Background())
	e.lesath.SetVersionErr(down)
	e.svc.RefreshLesath(context.Background())
	out, err := e.svc.Vet(context.Background(), in)
	if err != nil || out.Result == nil {
		t.Fatalf("Vet = %+v, %v; want the saved answer", out, err)
	}
	r := out.Result
	if !r.Cached || r.GaiaSourceID != "4611686018427387905" || r.RulesVersion != "2" || r.GaiaRelease != "Gaia DR4" ||
		len(r.Candidates) != 1 || r.Candidates[0].Index != 1 || r.Candidates[0].Answer != upstream.AnswerWarning {
		t.Fatalf("result = %+v", r)
	}
}

func TestVetChecksTheWholeStarWhenOneAnswerIsMissing(t *testing.T) {
	e := newEnv(t, tessStar)
	in := e.analyzed(t, candidate(3.5, 1765.4, "POTENTIAL"), candidate(8.25, 1770.1, "POTENTIAL"))
	e.save(t, 3.5, 2458765.4)
	if out, err := e.svc.Vet(context.Background(), in); err != nil || out.Token == "" {
		t.Fatalf("Vet = %+v, %v", out, err)
	}
	if p := e.vetPayload(t); len(p.Candidates) != 2 {
		t.Fatalf("candidates = %+v", p.Candidates)
	}
}

func TestVetRefusals(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*service.ExtractInput)
		kind   service.Kind
	}{
		"Kepler star":         {func(in *service.ExtractInput) { in.Mission = "Kepler" }, service.KindUnprocessable},
		"K2 star":             {func(in *service.ExtractInput) { in.Mission = "K2" }, service.KindUnprocessable},
		"uploaded curve":      {func(in *service.ExtractInput) { in.UploadToken = "x" }, service.KindInvalid},
		"other settings":      {func(in *service.ExtractInput) { in.DownloadAll = true }, service.KindNotFound},
		"run without a score": {func(in *service.ExtractInput) { in.RunID = "other" }, service.KindNotFound},
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t, tessStar)
			in := e.analyzed(t, candidate(3.5, 1765.4, "POTENTIAL"))
			tc.change(&in)
			_, err := e.svc.Vet(context.Background(), in)
			if got := kindOf(t, err); got != tc.kind {
				t.Fatalf("kind = %d (%v), want %d", got, err, tc.kind)
			}
		})
	}
}

func TestVetIsUnavailableUntilLesathAnswers(t *testing.T) {
	e := newEnv(t, func(e *env) { tessStar(e); e.lesath.SetVersionErr(down) })
	in := e.analyzed(t, candidate(3.5, 1765.4, "POTENTIAL"))
	_, err := e.svc.Vet(context.Background(), in)
	if kindOf(t, err) != service.KindUnavailable || strings.Contains(err.Error(), "refused") {
		t.Fatalf("err = %v", err)
	}
	if shaula, fang := e.svc.Versions(); shaula == "" || fang == "" {
		t.Error("Lesath must not affect readiness")
	}

	e.lesath.SetVersionErr(nil)
	if out, err := e.svc.Vet(context.Background(), in); err != nil || out.Token == "" {
		t.Fatalf("Vet = %+v, %v; it must recover as soon as Lesath is back", out, err)
	}
}

func TestVetJobsHaveTheirOwnSlotsAndQueue(t *testing.T) {
	e := newEnv(t, func(e *env) { tessStar(e); e.cfg.MaxActive, e.cfg.MaxVetActive, e.cfg.MaxQueue = 1, 1, 5 })
	ctx := context.Background()
	for _, sigma := range []float64{3, 4} { // one runs, one waits
		if _, err := e.svc.Extract(ctx, service.ExtractInput{Query: "Star", Mission: "TESS", SigmaClip: floatPtr(sigma)}); err != nil {
			t.Fatal(err)
		}
	}
	in := e.analyzed(t, candidate(3.5, 1765.4, "POTENTIAL"))
	first, err := e.svc.Vet(ctx, in)
	if err != nil || first.Position != 0 {
		t.Fatalf("Vet = %+v, %v; busy extractions must not hold up a check", first, err)
	}
	e.vetPayload(t)

	again, err := e.svc.Vet(ctx, in)
	if err != nil || again.Position != 0 || again.Token == first.Token {
		t.Fatalf("Vet = %+v, %v; want the running job joined with an own token", again, err)
	}

	other := e.analyzed(t, candidate(9.0, 1765.4, "POTENTIAL"))
	waiting, err := e.svc.Vet(ctx, other)
	if err != nil || waiting.Position != 1 {
		t.Fatalf("Vet = %+v, %v; want place 1 in the checks' own queue", waiting, err)
	}
	view, err := e.svc.Status(ctx, waiting.Token)
	if err != nil || view.Kind != jobs.KindVet || view.Position != 1 {
		t.Fatalf("Status = %+v, %v", view, err)
	}
}

func TestVetRefusesAnAnalysisThatWasReplaced(t *testing.T) {
	e := newEnv(t, tessStar)
	ctx := context.Background()
	hashOf := func(in service.ExtractInput) string {
		t.Helper()
		out, err := e.svc.Analyze(ctx, in)
		if err != nil || out.Result.FeaturesHash == "" {
			t.Fatalf("Analyze = %+v, %v; want the hash of its features", out.Result, err)
		}
		return out.Result.FeaturesHash
	}
	in := e.analyzed(t, candidate(3.5, 1765.4, "POTENTIAL"))
	in.FeaturesHash = hashOf(in)
	if out, err := e.svc.Vet(ctx, in); err != nil || out.Token == "" {
		t.Fatalf("Vet = %+v, %v", out, err)
	}
	fresh := e.analyzed(t, candidate(3.5, 1766.1, "POTENTIAL")) // same period, another dip
	if _, err := e.svc.Vet(ctx, in); kindOf(t, err) != service.KindNotFound {
		t.Fatalf("err = %v; an old page must not get the answers of the new analysis", err)
	}
	fresh.FeaturesHash = hashOf(fresh)
	if _, err := e.svc.Vet(ctx, fresh); err != nil {
		t.Fatal(err)
	}
}
