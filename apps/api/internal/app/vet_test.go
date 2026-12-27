package app_test

import (
	"context"
	"strings"
	"testing"
	"time"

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

func TestAbandonedChecksAreDroppedAndShutdownInterruptsARunningOne(t *testing.T) {
	g := newRig(t, map[string]string{"ANTARES_MAX_VET_ACTIVE": "1"}, tessStar)
	g.lesath.CheckFn = func(ctx context.Context, _ upstream.CheckRequest, _ func(upstream.Progress)) (upstream.StarCheck, error) {
		<-ctx.Done()
		return upstream.StarCheck{}, ctx.Err()
	}
	submit := func(extra string) string {
		t.Helper()
		body := `{"query":"Star","mission":"TESS"` + extra + `}`
		if code, out := g.post(t, "/analyze", body); code == 202 {
			drain(g.dial(t, out["subscription_path"].(string)))
		}
		code, out := g.post(t, "/vet", body)
		if code != 202 {
			t.Fatalf("vet = %d %v", code, out)
		}
		return out["subscription_path"].(string)
	}
	g.fang.Runs = []upstream.Run{{RunID: "b"}, {RunID: "a"}}
	running, waiting := submit(""), submit(`,"run_id":"a"`)

	time.Sleep(120 * time.Millisecond) // longer than the rig's promotion grace
	g.app.Tick(context.Background())
	if _, view := g.get(t, waiting); view["state"] != "dropped" {
		t.Errorf("unwatched queued check = %v", view)
	}
	if _, view := g.get(t, running); view["state"] != "running" {
		t.Errorf("running check = %v; it must not be dropped", view)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	_ = g.app.Shutdown(ctx)
	if _, view := g.get(t, running); view["state"] != "failed" || view["error"] != "interrupted: the API is shutting down" {
		t.Errorf("after shutdown = %v", view)
	}
}

func TestASilentCheckStallsWhileAnAnalysisRuns(t *testing.T) {
	g := newRig(t, map[string]string{"ANTARES_STALL_TIMEOUT": "500ms"}, tessStar)
	if last := g.follow(t, "/analyze"); last.Type != hub.TypeResult {
		t.Fatalf("first analysis ended with %+v", last)
	}
	g.lesath.CheckFn = func(ctx context.Context, _ upstream.CheckRequest, _ func(upstream.Progress)) (upstream.StarCheck, error) {
		<-ctx.Done()
		return upstream.StarCheck{}, ctx.Err()
	}
	started, checkOver := make(chan struct{}), make(chan struct{})
	extract := g.shaula.ExtractFn
	g.shaula.ExtractFn = func(ctx context.Context, req upstream.ExtractRequest, progress func(upstream.Progress)) (upstream.FeatureSet, error) {
		close(started)
		for {
			select {
			case <-ctx.Done():
				return upstream.FeatureSet{}, ctx.Err()
			case <-checkOver:
				return extract(ctx, req, progress)
			case <-time.After(20 * time.Millisecond):
				progress(upstream.Progress{Stage: "searching", Message: "still busy"})
			}
		}
	}
	code, analysis := g.post(t, "/analyze", `{"query":"Star","mission":"TESS","sigma_clip":4}`)
	if code != 202 {
		t.Fatalf("second analysis = %d %v", code, analysis)
	}
	<-started

	code, check := g.post(t, "/vet", vetBody)
	if code != 202 {
		t.Fatalf("vet = %d %v", code, check)
	}
	drain(g.dial(t, check["subscription_path"].(string)))
	_, view := g.get(t, check["subscription_path"].(string))
	if message, _ := view["error"].(string); view["state"] != "failed" || !strings.Contains(message, "no progress") {
		t.Errorf("silent check = %v", view)
	}
	if _, view := g.get(t, analysis["subscription_path"].(string)); view["state"] != "running" {
		t.Errorf("analysis during the stall = %v", view)
	}
	close(checkOver)
	drain(g.dial(t, analysis["subscription_path"].(string)))
	if _, view := g.get(t, analysis["subscription_path"].(string)); view["state"] != "done" {
		t.Errorf("analysis after the stall = %v", view)
	}

	g.lesath.CheckFn = nil
	if last := g.follow(t, "/vet"); last.Type != hub.TypeResult {
		t.Errorf("the next check ended with %+v", last)
	}
	if n := len(g.lesath.Requests()); n != 2 {
		t.Errorf("Lesath was asked %d times, want 2: the stalled check must not be saved", n)
	}
}
