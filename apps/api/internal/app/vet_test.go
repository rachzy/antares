package app_test

import (
	"context"
	"testing"

	"antares/api/internal/hub"
	"antares/api/internal/upstream"
	"antares/api/internal/upstream/fake"
)

const vetBody = `{"query":"Star","mission":"TESS"}`

func tessStar(shaula *fake.Shaula, fang *fake.Fang) {
	shaula.ResolveFn = func(context.Context, upstream.ResolveRequest) (upstream.Resolved, error) {
		return upstream.Resolved{Catalog: "TIC", CatalogID: "1", RA: 10, Dec: 10, DisplayName: "Star", Designation: "TIC 1"}, nil
	}
	shaula.ExtractFn = func(_ context.Context, req upstream.ExtractRequest, _ func(upstream.Progress)) (upstream.FeatureSet, error) {
		return upstream.FeatureSet{Target: req.Target, Mission: req.Mission, LibraryVersion: "0.0.1a0",
			Rows: []map[string]any{{"period_days": 3.5, "t0": 1765.4}}}, nil
	}
	fang.PredictFn = func(_ context.Context, req upstream.PredictRequest) (upstream.Prediction, error) {
		return upstream.Prediction{ModelRunID: req.RunID, SchemaVersion: 1,
			Rows: []map[string]any{{"period_days": 3.5, "t0": 1765.4, "prediction": "POTENTIAL"}}}, nil
	}
}

// follow submits and returns the job's last event.
func (g *rig) follow(t *testing.T, path string) hub.Event {
	t.Helper()
	code, body := g.post(t, path, vetBody)
	if code != 202 {
		t.Fatalf("%s = %d %v", path, code, body)
	}
	events, _ := drain(g.dial(t, body["subscription_path"].(string)))
	if len(events) == 0 {
		t.Fatalf("%s: no events", path)
	}
	return events[len(events)-1]
}

func TestVetFlowEndToEnd(t *testing.T) {
	g := newRig(t, nil, tessStar)
	if code, body := g.post(t, "/vet", vetBody); code != 404 {
		t.Fatalf("before the analysis: %d %v", code, body)
	}
	if last := g.follow(t, "/analyze"); last.Type != hub.TypeResult {
		t.Fatalf("analyze ended with %+v", last)
	}
	if last := g.follow(t, "/vet"); last.Type != hub.TypeResult {
		t.Fatalf("vet ended with %+v", last)
	}
	code, body := g.post(t, "/vet", vetBody)
	result, _ := body["result"].(map[string]any)
	if code != 200 || result["cached"] != true || len(g.lesath.Requests()) != 1 {
		t.Fatalf("second vet = %d %v after %d checks", code, body, len(g.lesath.Requests()))
	}
}

func TestAnalysesWorkWithoutLesath(t *testing.T) {
	g := newRig(t, nil, tessStar)
	g.lesath.CheckFn = func(context.Context, upstream.CheckRequest, func(upstream.Progress)) (upstream.StarCheck, error) {
		return upstream.StarCheck{}, &upstream.Error{Kind: upstream.KindUnavailable, Message: "the archive did not answer"}
	}
	g.lesath.SetVersionErr(&upstream.Error{Kind: upstream.KindUnavailable, Message: "connection refused"})
	g.app.Tick(context.Background())

	if _, body := g.get(t, "/healthz"); body["ready"] != true {
		t.Errorf("health = %v", body)
	}
	if last := g.follow(t, "/analyze"); last.Type != hub.TypeResult {
		t.Fatalf("analyze ended with %+v", last)
	}
	if code, body := g.post(t, "/vet", vetBody); code != 503 {
		t.Fatalf("vet = %d %v, want 503", code, body)
	}

	g.lesath.SetVersionErr(nil)
	// Twice: the archive's failure must not have been saved as an answer.
	for range 2 {
		if last := g.follow(t, "/vet"); last.Type != hub.TypeError {
			t.Fatalf("vet ended with %+v, want an error", last)
		}
	}
}
