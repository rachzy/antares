package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"antares/api/internal/service"
)

func (a *API) upload(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Content-Type") != "application/octet-stream" {
		a.writeError(w, r, badRequest("send a binary FITS file"))
		return
	}
	limit := int64(a.cfg.UploadBytes)
	large := &httpError{http.StatusRequestEntityTooLarge, "too_large", "file exceeds the upload limit"}
	if r.ContentLength > limit {
		a.writeError(w, r, large)
		return
	}
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Now().Add(5 * time.Minute))
	defer controller.SetReadDeadline(time.Time{})
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	w.Header().Set("Cache-Control", "no-store")
	started := false
	send := func(event service.UploadEvent) error {
		if !started {
			w.Header().Set("Content-Type", "application/x-ndjson")
			started = true
		}
		if err := json.NewEncoder(w).Encode(event); err != nil {
			return err
		}
		return controller.Flush()
	}
	if err := a.be.Upload(r.Context(), r.Body, send); err != nil {
		if started {
			_ = send(service.UploadEvent{Error: "unavailable"})
			return
		}
		var sizeErr *http.MaxBytesError
		if errors.As(err, &sizeErr) {
			err = large
		}
		a.writeError(w, r, err)
	}
}

func (a *API) removeUpload(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token string `json:"upload_token"`
	}
	if err := decode(w, r, &req); err != nil {
		a.writeError(w, r, err)
		return
	}
	if req.Token == "" {
		a.writeError(w, r, badRequest("missing upload token"))
		return
	}
	a.be.RemoveUpload(req.Token)
	w.WriteHeader(http.StatusNoContent)
}
