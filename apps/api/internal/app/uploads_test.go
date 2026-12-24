package app_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"antares/api/internal/service"
	"antares/api/internal/upstream"
	"antares/api/internal/upstream/fake"
)

func uploadFile(t *testing.T, g *rig, raw string) string {
	t.Helper()
	resp, err := http.Post(g.srv.URL+"/uploads", "application/octet-stream", strings.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	events := json.NewDecoder(resp.Body)
	var token string
	for i := 0; i <= 5; i++ {
		var event service.UploadEvent
		if err := events.Decode(&event); err != nil || event.Step != i || event.Error != "" {
			t.Fatalf("check %d: %+v %v", i, event, err)
		}
		if i == 0 {
			token = event.Token
		}
		if i == 5 && event.Ready == nil {
			t.Fatal("missing summary")
		}
	}
	return `{"upload_token":"` + token + `"}`
}

func TestUploadIsolation(t *testing.T) {
	gate := make(chan struct{})
	g := newRig(t, map[string]string{"ANTARES_MAX_ACTIVE": "3"}, func(s *fake.Shaula, _ *fake.Fang) {
		s.ValidateFn = func(_ context.Context, _ io.Reader, report func(upstream.Validation)) error {
			for i := 1; i <= 5; i++ {
				report(upstream.Validation{Step: i, Star: fake.DefaultResolved(), Mission: "Kepler", Points: 120})
			}
			return nil
		}
		s.ExtractFn = func(ctx context.Context, req upstream.ExtractRequest, _ func(upstream.Progress)) (upstream.FeatureSet, error) {
			select {
			case <-gate:
			case <-ctx.Done():
				return upstream.FeatureSet{}, ctx.Err()
			}
			set := fake.DefaultFeatureSet(req)
			source := "archive"
			if req.File != nil {
				data, err := io.ReadAll(req.File)
				if err != nil {
					return set, err
				}
				source = string(data)
			}
			set.Rows[0]["source"] = source
			return set, nil
		}
	})
	first, second := uploadFile(t, g, "first"), uploadFile(t, g, "second")
	if status, _ := g.post(t, "/analyze", first); status != 400 {
		t.Error(status)
	}
	tokens := map[string]string{}
	for name, req := range map[string]string{"first": first, "second": second, "archive": `{"query":"Kepler-186"}`} {
		status, job := g.post(t, "/pipeline/extract", req)
		if status != 202 {
			close(gate)
			t.Fatalf("submit: %d %v", status, job)
		}
		tokens[name] = text(t, job, "token")
	}
	g.post(t, "/uploads/remove", first)
	close(gate)
	if status, _ := g.post(t, "/pipeline/extract", first); status != 404 {
		t.Error(status)
	}
	for name, token := range tokens {
		eventually(t, "extraction", func() bool { return stateOf(g, t, token) == "done" })
		_, view := g.get(t, "/subscription/"+token+"/features")
		rows := view["features"].([]any)
		if rows[0].(map[string]any)["source"] != name {
			t.Fatalf("%s received %v", name, view)
		}
		if name == "first" {
			body, err := json.Marshal(map[string]any{"features": rows})
			if err != nil {
				t.Fatal(err)
			}
			if code, _ := g.post(t, "/ml/predict", string(body)); code != 200 {
				t.Fatalf("predict: %d", code)
			}
			calls := g.fang.PredictRequests()
			if len(calls) != 1 || calls[0].Rows[0]["source"] != "first" {
				t.Fatalf("unexpected model input: %v", calls)
			}
		}
	}
	_, view := g.get(t, "/targets/features?query=Kepler-186")
	if view["features"].([]any)[0].(map[string]any)["source"] != "archive" || g.shaula.ExtractCount() != 3 {
		t.Fatal(view)
	}
}

func TestUploadSize(t *testing.T) {
	g := newRig(t, map[string]string{"ANTARES_UPLOAD_BYTES": "4"}, nil)
	resp, err := http.Post(g.srv.URL+"/uploads", "application/octet-stream", io.NopCloser(strings.NewReader("12345")))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 413 {
		t.Fatal(resp.StatusCode)
	}
}
