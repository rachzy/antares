package cache_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	"antares/api/internal/cache"
	"antares/api/internal/testdb"
	"antares/api/internal/upstream"
)

func gaiaEntry(period float64) cache.GaiaCheck {
	depth := 0.01
	return cache.GaiaCheck{
		TICID:        1,
		Inputs:       upstream.CheckCandidate{PeriodDays: period, T0BJD: 2458765.4321, Depth: &depth},
		Version:      upstream.GaiaVersion{Library: "0.1.0", Rules: "2", Release: "Gaia DR4"},
		GaiaSourceID: "4611686018427387905",
		Check: upstream.CandidateCheck{
			Answer: "warning",
			Orbit:  upstream.CheckResult{Answer: "nothing_found", Reason: "r", Numbers: map[string]any{"a": 1.5}},
		},
		CreatedAt: time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC),
	}
}

func TestGaiaChecksRoundTrip(t *testing.T) {
	ctx := context.Background()
	checks := cache.GaiaCheckCache{DB: testdb.Open(t)}
	first, second := gaiaEntry(3.5), gaiaEntry(7)
	if err := checks.Put(ctx, []cache.GaiaCheck{first, second}); err != nil {
		t.Fatal(err)
	}
	for _, want := range []cache.GaiaCheck{first, second} {
		got, ok, err := checks.Get(ctx, 1, want.Inputs, want.Version)
		if err != nil || !ok || !reflect.DeepEqual(got, want) {
			t.Fatalf("Get = %+v, %v, %v; want %+v", got, ok, err, want)
		}
	}
}

func TestGaiaChecksMissWhenAnythingBehindTheAnswerChanges(t *testing.T) {
	ctx := context.Background()
	checks := cache.GaiaCheckCache{DB: testdb.Open(t)}
	entry := gaiaEntry(3.5)
	if err := checks.Put(ctx, []cache.GaiaCheck{entry}); err != nil {
		t.Fatal(err)
	}
	uncertainty := 0.001
	for name, change := range map[string]func(*cache.GaiaCheck){
		"star":               func(e *cache.GaiaCheck) { e.TICID = 2 },
		"period":             func(e *cache.GaiaCheck) { e.Inputs.PeriodDays = 3.50001 },
		"t0":                 func(e *cache.GaiaCheck) { e.Inputs.T0BJD++ },
		"unknown depth":      func(e *cache.GaiaCheck) { e.Inputs.Depth = nil },
		"duration":           func(e *cache.GaiaCheck) { e.Inputs.DurationHours = &uncertainty },
		"period uncertainty": func(e *cache.GaiaCheck) { e.Inputs.PeriodErrorDays = &uncertainty },
		"t0 uncertainty":     func(e *cache.GaiaCheck) { e.Inputs.T0ErrorDays = &uncertainty },
		"rules":              func(e *cache.GaiaCheck) { e.Version.Rules = "3" },
		"release":            func(e *cache.GaiaCheck) { e.Version.Release = "Gaia DR5" },
	} {
		e := gaiaEntry(3.5)
		change(&e)
		if _, ok, err := checks.Get(ctx, e.TICID, e.Inputs, e.Version); ok || err != nil {
			t.Errorf("%s: Get = %v, %v; want a miss", name, ok, err)
		}
	}
	entry.Version.Library = "0.2.0"
	if _, ok, _ := checks.Get(ctx, 1, entry.Inputs, entry.Version); !ok {
		t.Error("a library release that keeps the rules must keep the answers")
	}
}

func TestPuttingAGaiaCheckAgainReplacesIt(t *testing.T) {
	ctx := context.Background()
	checks := cache.GaiaCheckCache{DB: testdb.Open(t)}
	entry := gaiaEntry(3.5)
	for _, answer := range []string{"warning", "nothing_found"} {
		entry.Check.Answer = answer
		if err := checks.Put(ctx, []cache.GaiaCheck{entry}); err != nil {
			t.Fatal(err)
		}
	}
	if got, _, _ := checks.Get(ctx, 1, entry.Inputs, entry.Version); got.Check.Answer != "nothing_found" {
		t.Fatalf("answer = %q", got.Check.Answer)
	}
}
