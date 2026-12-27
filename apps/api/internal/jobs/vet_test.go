package jobs_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"antares/api/internal/cache"
	"antares/api/internal/hub"
	"antares/api/internal/jobs"
	"antares/api/internal/upstream"
	"antares/api/internal/upstream/fake"
)

var vetInputs = []upstream.CheckCandidate{
	{PeriodDays: 3.5, T0BJD: 2458765.4},
	{PeriodDays: 8.25, T0BJD: 2458770.1, DurationHours: ptr(2.5), Depth: ptr(0.01)},
}

func ptr(v float64) *float64 { return &v }

func (g *rig) vet(t *testing.T, lesath *fake.Lesath) (jobs.Job, cache.GaiaCheckCache) {
	t.Helper()
	checks := cache.GaiaCheckCache{DB: g.store.DB}
	g.runner.Lesath, g.runner.GaiaChecks = lesath, checks
	body, err := json.Marshal(jobs.VetPayload{
		Target: jobs.TargetInfo{Catalog: "TIC", CatalogID: "1", Designation: "TIC 1"}, TICID: 1, ModelRunID: "run-1",
		Candidates: []jobs.VetCandidate{{Index: 0, Inputs: vetInputs[0]}, {Index: 2, Inputs: vetInputs[1]}},
	})
	if err != nil {
		t.Fatal(err)
	}
	joined, err := g.store.Join(context.Background(), jobs.NewJob{
		Kind: jobs.KindVet, DedupeKey: "vet", TargetID: g.target, Request: body,
	}, time.Now(), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	g.runner.Execute(context.Background(), joined.Job.ID)
	return g.job(t, joined.Job.ID), checks
}

func (g *rig) saved(t *testing.T, checks cache.GaiaCheckCache) int {
	t.Helper()
	n := 0
	for _, inputs := range vetInputs {
		if _, ok, err := checks.Get(context.Background(), 1, inputs, fake.DefaultGaiaVersion()); err != nil {
			t.Fatal(err)
		} else if ok {
			n++
		}
	}
	return n
}

func TestVetJobReturnsAndSavesTheAnswers(t *testing.T) {
	g := newRig(t)
	lesath := &fake.Lesath{}
	job, checks := g.vet(t, lesath)

	if job.State != jobs.StateDone {
		t.Fatalf("job = %+v", job)
	}
	var result jobs.VetResult
	if err := json.Unmarshal(job.Result, &result); err != nil {
		t.Fatal(err)
	}
	if result.Cached || result.GaiaSourceID != "4611686018427387905" || result.RulesVersion != "2" ||
		result.GaiaRelease != "Gaia DR4" || result.ModelRunID != "run-1" || result.Target.CatalogID != "1" {
		t.Errorf("result = %+v", result)
	}
	if len(result.Candidates) != 2 || result.Candidates[1].Index != 2 || result.Candidates[1].PeriodDays != 8.25 ||
		result.Candidates[1].T0BJD != 2458770.1 || result.Candidates[1].Answer != upstream.AnswerWarning {
		t.Errorf("candidates = %+v", result.Candidates)
	}
	if c := result.Candidates[1]; c.DurationHours == nil || *c.DurationHours != 2.5 || c.Depth == nil || *c.Depth != 0.01 {
		t.Errorf("candidate = %+v; it must name everything that was checked", c)
	}
	if c := result.Candidates[0]; c.DurationHours != nil || c.Depth != nil {
		t.Errorf("candidate = %+v; unknown values must be left out", c)
	}
	if n := g.saved(t, checks); n != 2 {
		t.Errorf("%d answers saved, want 2", n)
	}
	if got := lesath.Requests(); len(got) != 1 || got[0].TICID != 1 || len(got[0].Candidates) != 2 {
		t.Errorf("requests = %+v", got)
	}
	if g.shaula.ExtractCount() != 0 || g.fang.PredictCount() != 0 {
		t.Error("a vet job must not extract or score")
	}
	relayed := false
	for _, ev := range g.events(job.ID) {
		relayed = relayed || (ev.Type == hub.TypeProgress && ev.Stage == "gaia")
	}
	if !relayed {
		t.Error("Lesath's progress was not relayed")
	}
}

func TestVetJobFailureIsNeverSavedAsAnAnswer(t *testing.T) {
	for name, tc := range map[string]struct {
		err  error
		want string
	}{
		"archive down": {&upstream.Error{Kind: upstream.KindUnavailable, Message: "secret host"}, "the Gaia check service is unavailable; try again later"},
		"unexpected":   {errors.New("secret detail"), "internal error"},
	} {
		t.Run(name, func(t *testing.T) {
			g := newRig(t)
			job, checks := g.vet(t, &fake.Lesath{CheckFn: func(context.Context, upstream.CheckRequest, func(upstream.Progress)) (upstream.StarCheck, error) {
				return upstream.StarCheck{}, tc.err
			}})
			if job.State != jobs.StateFailed || job.Error != tc.want || strings.Contains(job.Error, "secret") {
				t.Errorf("job = %s %q, want failed %q", job.State, job.Error, tc.want)
			}
			if n := g.saved(t, checks); n != 0 {
				t.Errorf("%d answers saved, want none", n)
			}
		})
	}
}
