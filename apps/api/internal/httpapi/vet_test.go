package httpapi_test

import (
	"context"
	"encoding/json"
	"testing"

	"antares/api/internal/jobs"
	"antares/api/internal/service"
	"antares/api/internal/upstream"
)

func TestSavedGaiaChecksAreAnImmediate200(t *testing.T) {
	var got service.ExtractInput
	h := handler(t, &stub{vet: func(_ context.Context, in service.ExtractInput) (service.VetOutcome, error) {
		got = in
		return service.VetOutcome{Result: &jobs.VetResult{
			Cached: true, GaiaSourceID: "4611686018427387905", GaiaRelease: "Gaia DR4", RulesVersion: "2",
			Candidates: []jobs.VettedCandidate{{Index: 1, PeriodDays: 3.5, T0BJD: 2458765.4, CandidateCheck: upstream.CandidateCheck{Answer: "warning"}}},
		}}, nil
	}}, nil)

	rec := do(h, "POST", "/vet", `{"ra_deg":0,"dec_deg":-5,"mission":"TESS","sigma_clip":4,"download_all":true,
		"author":"SPOC","exptime":"short","use_tls":true,"mask_eclipses":true,"run_id":"r1","features_hash":"h1"}`)
	if rec.Code != 200 {
		t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
	}
	if got.RA == nil || *got.RA != 0 || *got.Dec != -5 || got.Mission != "TESS" || *got.SigmaClip != 4 || !got.DownloadAll ||
		got.Author != "SPOC" || got.Exptime != "short" || !got.UseTLS || !got.MaskEclipses || got.RunID != "r1" || got.FeaturesHash != "h1" {
		t.Errorf("input = %+v", got)
	}
	var body struct {
		Status string
		Result struct {
			SourceID   string           `json:"gaia_source_id"`
			Candidates []map[string]any `json:"candidates"`
		}
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Status != "done" || body.Result.SourceID != "4611686018427387905" || len(body.Result.Candidates) != 1 {
		t.Fatalf("body = %s", rec.Body.String())
	}
	if c := body.Result.Candidates[0]; c["index"] != 1.0 || c["answer"] != "warning" || c["period_days"] != 3.5 {
		t.Errorf("candidate = %v", c)
	}
}

func TestAQueuedGaiaCheckIs202(t *testing.T) {
	h := handler(t, &stub{vet: func(context.Context, service.ExtractInput) (service.VetOutcome, error) {
		return service.VetOutcome{Token: "tok", Position: 0}, nil
	}}, nil)
	rec := do(h, "POST", "/vet", `{"query":"TIC 1","mission":"TESS"}`)
	var body map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if rec.Code != 202 || body["status"] != "running" || body["subscription_path"] != "/subscription/tok" {
		t.Fatalf("%d %v", rec.Code, body)
	}
}

func TestTheClientCannotSupplyCandidatesOrUploads(t *testing.T) {
	h := handler(t, &stub{}, nil)
	for _, body := range []string{`{"query":"x","candidates":[]}`, `{"upload_token":"x"}`, `{"query":"x","force_refresh":true}`} {
		if rec := do(h, "POST", "/vet", body); rec.Code != 400 {
			t.Errorf("%s: status %d", body, rec.Code)
		}
	}
}
