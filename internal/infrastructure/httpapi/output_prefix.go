package httpapi

import (
	"errors"
	"net/http"

	"github.com/Muratovnik/routevane/internal/application"
)

func (h *handler) setOutputFQDNPrefix(w http.ResponseWriter, r *http.Request, id string) {
	var request struct {
		Prefix string `json:"fqdn_group_prefix"`
	}
	if !decodeJSON(w, r, &request) {
		return
	}
	output, err := h.backend.SetOutputFQDNPrefix(r.Context(), id, request.Prefix)
	if errors.Is(err, application.ErrFQDNPrefix) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_fqdn_prefix"})
		return
	}
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"output": output})
}

func (h *handler) setOutputFQDNReject(w http.ResponseWriter, r *http.Request, id string) {
	var request struct {
		ListID string `json:"list_id"`
		Reject *bool  `json:"reject"`
	}
	if !decodeJSON(w, r, &request) {
		return
	}
	if request.Reject == nil || request.ListID == "" {
		writeError(w, http.StatusBadRequest, "invalid_fqdn_reject")
		return
	}
	output, err := h.backend.SetOutputFQDNReject(r.Context(), id, request.ListID, *request.Reject)
	if errors.Is(err, application.ErrFQDNReject) {
		writeError(w, http.StatusBadRequest, "invalid_fqdn_reject")
		return
	}
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"output": output})
}

func (h *handler) importFQDNGroup(w http.ResponseWriter, r *http.Request, id string) {
	var request struct {
		RequestID string   `json:"request_id"`
		Title     string   `json:"title"`
		Entries   []string `json:"entries"`
		Reject    *bool    `json:"reject"`
	}
	if !decodeJSONLimit(w, r, &request, maxListValuesJSONBytes) {
		return
	}
	if request.Reject == nil {
		writeError(w, http.StatusBadRequest, "invalid_fqdn_import")
		return
	}
	list, err := h.backend.ImportFQDNGroup(r.Context(), id, request.RequestID, request.Title, request.Entries, *request.Reject)
	switch {
	case errors.Is(err, application.ErrFQDNImportConflict):
		writeError(w, http.StatusConflict, "fqdn_import_conflict")
	case errors.Is(err, application.ErrFQDNImportInvalid):
		writeError(w, http.StatusBadRequest, "invalid_fqdn_import")
	case err != nil:
		h.backendError(w, err)
	default:
		writeJSON(w, http.StatusCreated, map[string]any{"list": list})
	}
}
