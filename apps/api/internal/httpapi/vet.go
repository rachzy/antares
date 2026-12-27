package httpapi

import (
	"net/http"

	"antares/api/internal/service"
)

// vetRequest names a saved analysis. It has no way to send candidates: they come from the database.
type vetRequest struct {
	Query        string   `json:"query"`
	RA           *float64 `json:"ra_deg"`
	Dec          *float64 `json:"dec_deg"`
	Mission      string   `json:"mission"`
	SigmaClip    *float64 `json:"sigma_clip"`
	DownloadAll  bool     `json:"download_all"`
	Author       string   `json:"author"`
	Exptime      string   `json:"exptime"`
	UseTLS       bool     `json:"use_tls"`
	MaskEclipses bool     `json:"mask_eclipses"`
	RunID        string   `json:"run_id"`
	FeaturesHash string   `json:"features_hash"`
}

func (a *API) vet(w http.ResponseWriter, r *http.Request) {
	var req vetRequest
	if err := decode(w, r, &req); err != nil {
		a.writeError(w, r, err)
		return
	}
	outcome, err := a.be.Vet(r.Context(), service.ExtractInput{
		Query: req.Query, RA: req.RA, Dec: req.Dec, Mission: req.Mission, SigmaClip: req.SigmaClip,
		DownloadAll: req.DownloadAll, Author: req.Author, Exptime: req.Exptime, UseTLS: req.UseTLS,
		MaskEclipses: req.MaskEclipses, RunID: req.RunID, FeaturesHash: req.FeaturesHash,
	})
	if err != nil {
		a.writeError(w, r, err)
		return
	}
	if outcome.Result != nil {
		writeJSON(w, http.StatusOK, doneBody{Status: "done", Result: outcome.Result})
		return
	}
	writeQueued(w, outcome.Token, outcome.Position)
}
