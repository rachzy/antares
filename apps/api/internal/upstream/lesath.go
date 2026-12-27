package upstream

import (
	"context"
	"fmt"
	"io"

	lesathv1 "github.com/rachzy/antares/libs/proto/gen/go/antares/lesath/v1"
	"google.golang.org/grpc"
)

// Answers of a Gaia check. A warning never rejects a candidate, and AnswerNothingFound is never
// evidence for a planet.
const (
	AnswerWarning       = "warning"
	AnswerNothingFound  = "nothing_found"
	AnswerNotEnoughData = "not_enough_data"
)

// CheckCandidate is what a Gaia check needs to know about a candidate. T0BJD is a full Julian date.
// A nil field is unknown; Shaula reports no uncertainties yet. Its JSON is part of the key of saved
// answers, so new fields must be omitted when empty.
type CheckCandidate struct {
	PeriodDays      float64  `json:"period_days"`
	T0BJD           float64  `json:"t0_bjd"`
	DurationHours   *float64 `json:"duration_hours,omitempty"`
	Depth           *float64 `json:"depth,omitempty"`
	PeriodErrorDays *float64 `json:"period_error_days,omitempty"`
	T0ErrorDays     *float64 `json:"t0_error_days,omitempty"`
}

// CheckRequest asks for the candidates of one TESS star to be checked.
type CheckRequest struct {
	TICID      int64
	Candidates []CheckCandidate
}

// GaiaVersion is what an answer depends on: Lesath's rules and the Gaia release. Library is only
// informative.
type GaiaVersion struct {
	Library string
	Rules   string
	Release string
}

// CheckResult is the outcome of one check with the values behind it.
type CheckResult struct {
	Answer  string         `json:"answer"`
	Reason  string         `json:"reason"`
	Numbers map[string]any `json:"numbers"`
}

// CandidateCheck is a candidate's overall answer and its three checks.
type CandidateCheck struct {
	Answer    string      `json:"answer"`
	Orbit     CheckResult `json:"orbit"`
	Swing     CheckResult `json:"swing"`
	Neighbour CheckResult `json:"neighbour"`
}

// StarCheck holds the answers in the order of the requested candidates. GaiaSourceID has 19 digits,
// too many for a JSON number, and is empty when the star was not found in Gaia.
type StarCheck struct {
	GaiaSourceID string
	Version      GaiaVersion
	Candidates   []CandidateCheck
}

// Lesath is the service that checks candidates against the Gaia archive. Check calls onProgress on
// the calling goroutine before it returns. An archive that does not answer is KindUnavailable,
// never an answer.
type Lesath interface {
	Version(ctx context.Context) (GaiaVersion, error)
	Check(ctx context.Context, req CheckRequest, onProgress func(Progress)) (StarCheck, error)
}

type lesathClient struct{ c lesathv1.LesathClient }

// NewLesath returns a Lesath client over cc.
func NewLesath(cc grpc.ClientConnInterface) Lesath {
	return &lesathClient{c: lesathv1.NewLesathClient(cc)}
}

func (l *lesathClient) Version(ctx context.Context) (GaiaVersion, error) {
	r, err := l.c.GetVersion(ctx, &lesathv1.GetVersionRequest{})
	if err != nil {
		return GaiaVersion{}, mapError(ctx, err)
	}
	return newGaiaVersion(r)
}

// newGaiaVersion refuses a version without rules or release, since saved answers are keyed on both.
func newGaiaVersion(r interface {
	GetLibraryVersion() string
	GetRulesVersion() string
	GetGaiaRelease() string
}) (GaiaVersion, error) {
	v := GaiaVersion{Library: r.GetLibraryVersion(), Rules: r.GetRulesVersion(), Release: r.GetGaiaRelease()}
	if v.Rules == "" || v.Release == "" {
		return GaiaVersion{}, &Error{Kind: KindInternal, Message: "the rules version or the Gaia release is missing"}
	}
	return v, nil
}

func (l *lesathClient) Check(ctx context.Context, req CheckRequest, onProgress func(Progress)) (StarCheck, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	in := &lesathv1.CheckCandidatesRequest{TicId: req.TICID}
	for _, c := range req.Candidates {
		in.Candidates = append(in.Candidates, &lesathv1.Candidate{
			PeriodDays: c.PeriodDays, T0Bjd: c.T0BJD, DurationHours: c.DurationHours, Depth: c.Depth,
			PeriodErrorDays: c.PeriodErrorDays, T0ErrorDays: c.T0ErrorDays,
		})
	}
	stream, err := l.c.CheckCandidates(ctx, in)
	if err != nil {
		return StarCheck{}, mapError(ctx, err)
	}

	var result *lesathv1.StarResult
	for {
		event, err := stream.Recv()
		if err == io.EOF {
			break
		}
		if err != nil {
			return StarCheck{}, mapError(ctx, err)
		}
		if p := event.GetProgress(); p != nil {
			progress := Progress{Stage: p.GetStage(), Message: p.GetMessage()}
			if p.GetHasFraction() {
				fraction := p.GetFraction()
				progress.Fraction = &fraction
			}
			onProgress(progress)
		}
		if r := event.GetResult(); r != nil {
			if result != nil {
				return StarCheck{}, &Error{Kind: KindInternal, Message: "the check stream held more than one result"}
			}
			result = r
		}
	}
	if result == nil {
		return StarCheck{}, &Error{Kind: KindInternal, Message: "the check stream ended without a result"}
	}
	if len(result.GetCandidates()) != len(req.Candidates) {
		return StarCheck{}, &Error{Kind: KindInternal, Message: fmt.Sprintf(
			"%d candidates were checked, %d were requested", len(result.GetCandidates()), len(req.Candidates))}
	}
	if want := fmt.Sprintf("TIC%d", req.TICID); result.GetStar() != want {
		return StarCheck{}, &Error{Kind: KindInternal, Message: fmt.Sprintf("%q was checked, %s was requested", result.GetStar(), want)}
	}
	return fromStarResult(result)
}

// consistent reports whether the overall answer follows from the three checks. The orbit check alone
// cannot say "nothing found", because Gaia lists no orbit for most stars.
func (c CandidateCheck) consistent() bool {
	want := AnswerNotEnoughData
	switch {
	case c.Orbit.Answer == AnswerWarning || c.Swing.Answer == AnswerWarning || c.Neighbour.Answer == AnswerWarning:
		want = AnswerWarning
	case c.Swing.Answer == AnswerNothingFound || c.Neighbour.Answer == AnswerNothingFound:
		want = AnswerNothingFound
	}
	return c.Answer == want
}

func fromStarResult(r *lesathv1.StarResult) (StarCheck, error) {
	version, err := newGaiaVersion(r)
	if err != nil {
		return StarCheck{}, err
	}
	out := StarCheck{GaiaSourceID: r.GetGaiaSourceId(), Version: version}
	var failure error
	answer := func(a lesathv1.Answer) string {
		switch a {
		case lesathv1.Answer_ANSWER_WARNING:
			return AnswerWarning
		case lesathv1.Answer_ANSWER_NOTHING_FOUND:
			return AnswerNothingFound
		case lesathv1.Answer_ANSWER_NOT_ENOUGH_DATA:
			return AnswerNotEnoughData
		}
		failure = &Error{Kind: KindInternal, Message: fmt.Sprintf("unknown answer %s", a)}
		return ""
	}
	check := func(c *lesathv1.CheckResult) CheckResult {
		return CheckResult{Answer: answer(c.GetAnswer()), Reason: c.GetReason(), Numbers: c.GetNumbers().AsMap()}
	}
	for _, c := range r.GetCandidates() {
		out.Candidates = append(out.Candidates, CandidateCheck{
			Answer: answer(c.GetAnswer()), Orbit: check(c.GetOrbit()), Swing: check(c.GetSwing()), Neighbour: check(c.GetNeighbour()),
		})
	}
	if failure != nil {
		return StarCheck{}, failure
	}
	for _, c := range out.Candidates {
		if !c.consistent() {
			return StarCheck{}, &Error{Kind: KindInternal, Message: fmt.Sprintf("the answer %q does not follow from its checks", c.Answer)}
		}
		if out.GaiaSourceID == "" && c.Answer != AnswerNotEnoughData {
			return StarCheck{}, &Error{Kind: KindInternal, Message: fmt.Sprintf("the answer %q names no Gaia star", c.Answer)}
		}
	}
	return out, nil
}
