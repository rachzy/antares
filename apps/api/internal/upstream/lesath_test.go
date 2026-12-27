package upstream_test

import (
	"context"
	"reflect"
	"testing"

	lesathv1 "github.com/rachzy/antares/libs/proto/gen/go/antares/lesath/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/structpb"

	"antares/api/internal/upstream"
)

type fakeLesathServer struct {
	lesathv1.UnimplementedLesathServer
	check   func(*lesathv1.CheckCandidatesRequest, grpc.ServerStreamingServer[lesathv1.CheckCandidatesEvent]) error
	version *lesathv1.GetVersionResponse
}

func (f *fakeLesathServer) GetVersion(context.Context, *lesathv1.GetVersionRequest) (*lesathv1.GetVersionResponse, error) {
	if f.version != nil {
		return f.version, nil
	}
	return &lesathv1.GetVersionResponse{LibraryVersion: "0.1.0", ServiceVersion: "0.0.1", RulesVersion: "2", GaiaRelease: "Gaia DR4"}, nil
}

func (f *fakeLesathServer) CheckCandidates(r *lesathv1.CheckCandidatesRequest, s grpc.ServerStreamingServer[lesathv1.CheckCandidatesEvent]) error {
	return f.check(r, s)
}

type checkFn = func(*lesathv1.CheckCandidatesRequest, grpc.ServerStreamingServer[lesathv1.CheckCandidatesEvent]) error

func lesathClient(t *testing.T, check checkFn) upstream.Lesath {
	t.Helper()
	return upstream.NewLesath(dial(t, func(s *grpc.Server) { lesathv1.RegisterLesathServer(s, &fakeLesathServer{check: check}) }))
}

func starResult(answer lesathv1.Answer) *lesathv1.CheckCandidatesEvent {
	numbers, _ := structpb.NewStruct(map[string]any{"swing_km_s": 6.5})
	check := func(a lesathv1.Answer) *lesathv1.CheckResult {
		return &lesathv1.CheckResult{Answer: a, Reason: "because"}
	}
	swing := check(answer)
	swing.Numbers = numbers
	return &lesathv1.CheckCandidatesEvent{Event: &lesathv1.CheckCandidatesEvent_Result{Result: &lesathv1.StarResult{
		Star: "TIC1", GaiaSourceId: "4611686018427387905", GaiaRelease: "Gaia DR4", RulesVersion: "2", LibraryVersion: "0.1.0",
		Candidates: []*lesathv1.CandidateResult{{
			Answer: answer, Orbit: check(lesathv1.Answer_ANSWER_NOTHING_FOUND), Swing: swing,
			Neighbour: check(lesathv1.Answer_ANSWER_NOT_ENOUGH_DATA),
		}},
	}}}
}

func TestLesathVersionCarriesTheRulesAndTheRelease(t *testing.T) {
	got, err := lesathClient(t, nil).Version(context.Background())
	want := upstream.GaiaVersion{Library: "0.1.0", Rules: "2", Release: "Gaia DR4"}
	if err != nil || got != want {
		t.Fatalf("Version = %+v, %v; want %+v", got, err, want)
	}
}

func TestLesathVersionMustNameTheRulesAndTheRelease(t *testing.T) {
	for name, version := range map[string]*lesathv1.GetVersionResponse{
		"no rules":   {LibraryVersion: "0.1.0", GaiaRelease: "Gaia DR4"},
		"no release": {LibraryVersion: "0.1.0", RulesVersion: "2"},
	} {
		client := upstream.NewLesath(dial(t, func(s *grpc.Server) { lesathv1.RegisterLesathServer(s, &fakeLesathServer{version: version}) }))
		if got, err := client.Version(context.Background()); err == nil {
			t.Errorf("%s: Version = %+v, want an error", name, got)
		}
	}
}

func TestCheckSendsTheCandidatesAndReturnsTheAnswers(t *testing.T) {
	var seen *lesathv1.CheckCandidatesRequest
	client := lesathClient(t, func(r *lesathv1.CheckCandidatesRequest, s grpc.ServerStreamingServer[lesathv1.CheckCandidatesEvent]) error {
		seen = r
		_ = s.Send(&lesathv1.CheckCandidatesEvent{Event: &lesathv1.CheckCandidatesEvent_Progress{
			Progress: &lesathv1.Progress{Stage: "gaia", Message: "Asking Gaia", HasFraction: true, Fraction: 0}}})
		return s.Send(starResult(lesathv1.Answer_ANSWER_WARNING))
	})

	depth := 0.01
	var progress []upstream.Progress
	got, err := client.Check(context.Background(), upstream.CheckRequest{TICID: 1, Candidates: []upstream.CheckCandidate{
		{PeriodDays: 3.5, T0BJD: 2458765.4321, Depth: &depth},
	}}, func(p upstream.Progress) { progress = append(progress, p) })
	if err != nil {
		t.Fatal(err)
	}

	c := seen.GetCandidates()[0]
	if seen.GetTicId() != 1 || c.GetPeriodDays() != 3.5 || c.GetT0Bjd() != 2458765.4321 || c.GetDepth() != 0.01 {
		t.Errorf("request = %v", seen)
	}
	if c.DurationHours != nil || c.PeriodErrorDays != nil || c.T0ErrorDays != nil {
		t.Errorf("unknown values must be left out, not sent as 0: %v", c)
	}
	if len(progress) != 1 || progress[0].Stage != "gaia" || progress[0].Fraction == nil || *progress[0].Fraction != 0 {
		t.Errorf("progress = %+v", progress)
	}
	want := upstream.StarCheck{
		GaiaSourceID: "4611686018427387905",
		Version:      upstream.GaiaVersion{Library: "0.1.0", Rules: "2", Release: "Gaia DR4"},
		Candidates: []upstream.CandidateCheck{{
			Answer:    "warning",
			Orbit:     upstream.CheckResult{Answer: "nothing_found", Reason: "because", Numbers: map[string]any{}},
			Swing:     upstream.CheckResult{Answer: "warning", Reason: "because", Numbers: map[string]any{"swing_km_s": 6.5}},
			Neighbour: upstream.CheckResult{Answer: "not_enough_data", Reason: "because", Numbers: map[string]any{}},
		}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("Check = %+v\nwant    %+v", got, want)
	}
}

// altered answers with a valid warning after change.
func altered(change func(*lesathv1.StarResult)) checkFn {
	return func(_ *lesathv1.CheckCandidatesRequest, s grpc.ServerStreamingServer[lesathv1.CheckCandidatesEvent]) error {
		event := starResult(lesathv1.Answer_ANSWER_WARNING)
		change(event.GetResult())
		return s.Send(event)
	}
}

func TestCheckAcceptsEveryConsistentAnswer(t *testing.T) {
	const warning, clear, unknown = lesathv1.Answer_ANSWER_WARNING, lesathv1.Answer_ANSWER_NOTHING_FOUND, lesathv1.Answer_ANSWER_NOT_ENOUGH_DATA
	for name, tc := range map[string]struct {
		overall, orbit, swing, neighbour lesathv1.Answer
		star                             string
	}{
		"only the orbit warns":        {warning, warning, clear, unknown, "1"},
		"only the neighbour warns":    {warning, clear, unknown, warning, "1"},
		"only the neighbour is clear": {clear, clear, unknown, clear, "1"},
		"no orbit is not enough":      {unknown, clear, unknown, unknown, "1"},
		"star not in Gaia":            {unknown, unknown, unknown, unknown, ""},
	} {
		t.Run(name, func(t *testing.T) {
			client := lesathClient(t, altered(func(r *lesathv1.StarResult) {
				c := r.Candidates[0]
				c.Answer, c.Orbit.Answer, c.Swing.Answer, c.Neighbour.Answer = tc.overall, tc.orbit, tc.swing, tc.neighbour
				r.GaiaSourceId = tc.star
			}))
			if _, err := client.Check(context.Background(),
				upstream.CheckRequest{TICID: 1, Candidates: []upstream.CheckCandidate{{PeriodDays: 1, T0BJD: 2458000}}},
				func(upstream.Progress) {}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestCheckNeverTurnsAFailureIntoAnAnswer(t *testing.T) {
	type stream = grpc.ServerStreamingServer[lesathv1.CheckCandidatesEvent]
	for name, tc := range map[string]struct {
		check checkFn
		kind  upstream.Kind
	}{
		"archive down": {func(*lesathv1.CheckCandidatesRequest, stream) error {
			return status.Error(codes.Unavailable, "no reply")
		}, upstream.KindUnavailable},
		"both slots busy": {func(*lesathv1.CheckCandidatesRequest, stream) error {
			return status.Error(codes.ResourceExhausted, "busy")
		}, upstream.KindUnavailable},
		"no result": {func(*lesathv1.CheckCandidatesRequest, stream) error { return nil }, upstream.KindInternal},
		"unset answer": {func(_ *lesathv1.CheckCandidatesRequest, s stream) error {
			return s.Send(starResult(lesathv1.Answer_ANSWER_UNSPECIFIED))
		}, upstream.KindInternal},
		"two results": {func(_ *lesathv1.CheckCandidatesRequest, s stream) error {
			_ = s.Send(starResult(lesathv1.Answer_ANSWER_WARNING))
			return s.Send(starResult(lesathv1.Answer_ANSWER_NOTHING_FOUND))
		}, upstream.KindInternal},
		"no rules version": {func(_ *lesathv1.CheckCandidatesRequest, s stream) error {
			event := starResult(lesathv1.Answer_ANSWER_WARNING)
			event.GetResult().RulesVersion = ""
			return s.Send(event)
		}, upstream.KindInternal},
		"no Gaia release": {func(_ *lesathv1.CheckCandidatesRequest, s stream) error {
			event := starResult(lesathv1.Answer_ANSWER_WARNING)
			event.GetResult().GaiaRelease = ""
			return s.Send(event)
		}, upstream.KindInternal},
		"another star": {altered(func(r *lesathv1.StarResult) { r.Star = "TIC2" }), upstream.KindInternal},
		"no star":      {altered(func(r *lesathv1.StarResult) { r.Star = "" }), upstream.KindInternal},
		"nothing found beside a warning": {altered(func(r *lesathv1.StarResult) {
			r.Candidates[0].Answer = lesathv1.Answer_ANSWER_NOTHING_FOUND
		}), upstream.KindInternal},
		"nothing found when neither swing nor neighbour could look": {altered(func(r *lesathv1.StarResult) {
			r.Candidates[0].Answer = lesathv1.Answer_ANSWER_NOTHING_FOUND
			r.Candidates[0].Swing.Answer = lesathv1.Answer_ANSWER_NOT_ENOUGH_DATA
		}), upstream.KindInternal},
		"a warning no check gave": {altered(func(r *lesathv1.StarResult) {
			r.Candidates[0].Swing.Answer = lesathv1.Answer_ANSWER_NOTHING_FOUND
		}), upstream.KindInternal},
		"an answer without a Gaia star": {altered(func(r *lesathv1.StarResult) { r.GaiaSourceId = "" }), upstream.KindInternal},
		"missing candidate": {func(_ *lesathv1.CheckCandidatesRequest, s stream) error {
			event := starResult(lesathv1.Answer_ANSWER_WARNING)
			event.GetResult().Candidates = nil
			return s.Send(event)
		}, upstream.KindInternal},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := lesathClient(t, tc.check).Check(context.Background(),
				upstream.CheckRequest{TICID: 1, Candidates: []upstream.CheckCandidate{{PeriodDays: 1, T0BJD: 2458000}}},
				func(upstream.Progress) {})
			if err == nil || upstream.KindOf(err) != tc.kind {
				t.Fatalf("Check = %+v, %v; want an error of kind %d", got, err, tc.kind)
			}
		})
	}
}
