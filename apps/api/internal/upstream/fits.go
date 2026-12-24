package upstream

import (
	"context"
	"io"

	pb "github.com/rachzy/antares/libs/proto/gen/go/antares/shaula/v1"
)

// Validation reports a completed check, with the file summary on success.
type Validation struct {
	Step                 int
	Error                string
	Star                 Resolved
	Mission, Observation string
	SpanDays             float64
	Points               int
}

type chunkStream interface {
	Send(*pb.FitsChunk) error
	CloseSend() error
}

func sendFile(src io.Reader, stream chunkStream) error {
	for {
		buf := make([]byte, 256<<10)
		n, err := src.Read(buf)
		if n > 0 {
			if sendErr := stream.Send(&pb.FitsChunk{Data: buf[:n]}); sendErr != nil {
				// Recv reports the remote status.
				if sendErr == io.EOF {
					return nil
				}
				return sendErr
			}
		}
		if err == io.EOF {
			return stream.CloseSend()
		}
		if err != nil {
			return err
		}
	}
}

func (s *shaulaClient) Validate(ctx context.Context, file io.Reader, report func(Validation)) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stream, err := s.c.ValidateFits(ctx)
	if err == nil {
		err = sendFile(file, stream)
	}
	if err != nil {
		return mapError(ctx, err)
	}
	for {
		ev, err := stream.Recv()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return mapError(ctx, err)
		}
		info := ev.GetSummary()
		t := info.GetTarget()
		report(Validation{
			Step: int(ev.Step), Error: ev.Error,
			Star: Resolved{
				Catalog: t.GetCatalog(), CatalogID: t.GetCatalogId(),
				RA: t.GetRaDeg(), Dec: t.GetDecDeg(),
				DisplayName: t.GetDisplayName(), Designation: t.GetDesignation(),
			},
			Mission: info.GetMission(), Observation: info.GetObservation(),
			SpanDays: info.GetSpanDays(), Points: int(info.GetPoints()),
		})
	}
}
