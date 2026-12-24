package service

import (
	"context"
	"errors"
	"io"
	"time"

	"antares/api/internal/jobs"
	"antares/api/internal/upstream"
)

// UploadEvent is one line of the upload response. Only ready enables extraction.
type UploadEvent struct {
	Token string              `json:"upload_token,omitempty"`
	Step  int                 `json:"step"`
	Error string              `json:"error,omitempty"`
	Ready *jobs.UploadSummary `json:"ready,omitempty"`
}

// RemoveUpload revokes a file capability even if validation is still in progress.
func (s *Service) RemoveUpload(token string) { s.Uploads.Remove(token) }

// Upload validates a private file without occupying a pipeline subscription.
func (s *Service) Upload(ctx context.Context, src io.Reader, send func(UploadEvent) error) error {
	var token string
	var rejected bool
	result, err := s.Uploads.Receive(ctx, src, func(ctx context.Context, t string, file io.Reader) (jobs.UploadSummary, error) {
		token = t
		if err := send(UploadEvent{Token: t}); err != nil {
			return jobs.UploadSummary{}, err
		}
		ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
		var last upstream.Validation
		var streamErr error
		err := s.Shaula.Validate(ctx, file, func(v upstream.Validation) {
			if streamErr != nil || rejected {
				return
			}
			if v.Step != last.Step+1 || v.Step > 5 {
				streamErr = errors.New("unexpected validation step")
				cancel()
				return
			}
			last = v
			rejected = v.Error != ""
			if v.Step < 5 || rejected {
				streamErr = send(UploadEvent{Step: v.Step, Error: v.Error})
				if streamErr != nil {
					cancel()
				}
			}
		})
		if streamErr != nil {
			return jobs.UploadSummary{}, streamErr
		}
		if rejected {
			return jobs.UploadSummary{}, errf(KindUnprocessable, "file rejected")
		}
		if err != nil || last.Step != 5 || last.Star.CatalogID == "" || last.Mission == "" || last.Points == 0 {
			return jobs.UploadSummary{}, errf(KindUnavailable, "validation failed")
		}
		tStar := last.Star
		return jobs.UploadSummary{
			Target: jobs.TargetInfo{
				Catalog: tStar.Catalog, CatalogID: tStar.CatalogID, DisplayName: tStar.DisplayName,
				Designation: tStar.Designation, RA: tStar.RA, Dec: tStar.Dec,
			},
			Mission: last.Mission, Observation: last.Observation, SpanDays: last.SpanDays, Points: last.Points,
		}, nil
	})
	if rejected {
		return nil
	}
	if errors.Is(err, jobs.ErrCapacity) {
		return errf(KindBusy, "upload capacity reached; try again later")
	}
	if err != nil {
		return err
	}
	if err := send(UploadEvent{Step: 5, Ready: &result}); err != nil {
		s.RemoveUpload(token)
		return err
	}
	return nil
}
