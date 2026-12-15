// The transport for a profile and its outputs: the product's own unit and the
// formats bound to it. Composition is resolved on the server, so these
// handlers pass a request through and never decide what a profile contains.
package httpapi

import (
	"errors"
	"net/http"

	"github.com/Muratovnik/routevane/internal/application"
)

// The 512 profile-local domains alone can take 128 KiB in compact JSON.
// All three routes need room for that same draft plus the list and target IDs.
const maxProfileCompositionJSONBytes = 256 << 10

func (h *handler) createProfile(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Name string `json:"name"`
		application.ProfileComposition
	}
	if !decodeJSONLimit(w, r, &request, maxProfileCompositionJSONBytes) {
		return
	}
	profile, err := h.backend.CreateProfile(r.Context(), request.Name, request.ProfileComposition)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"profile": profile})
}

// previewComposition accepts the same composition fields as create and edit.
// A profile_id selects an edit. Echoing its stored composition preserves
// dormant preferences and sparse priority. Nothing is written.
// targets is optional: an absent or empty set asks
// about every target in the catalog. keep_addresses_targets names the targets
// whose format keeps addresses beside domains (ADR 0057), so their forecast
// counts what their build will publish. fqdn_group_prefix selects the name
// prefix that will be repeated in every line of a saved FQDN output.
func (h *handler) previewComposition(w http.ResponseWriter, r *http.Request) {
	var request application.ForecastRequest
	if !decodeJSONLimit(w, r, &request, maxProfileCompositionJSONBytes) {
		return
	}
	forecasts, err := h.backend.ForecastCompositionKeeping(r.Context(), request)
	if errors.Is(err, application.ErrFQDNPrefix) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_fqdn_prefix"})
		return
	}
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"targets": forecasts})
}

func (h *handler) listProfiles(w http.ResponseWriter, r *http.Request) {
	h.listProfilePage(w, r, application.ProfileShelfAll, "")
}

// listProfilePage keeps every list read bounded. The cursor is returned by the
// preceding page in the path rather than a query string, because API requests
// with query parameters are rejected before routing.
func (h *handler) listProfilePage(w http.ResponseWriter, r *http.Request, shelf application.ProfileShelf, afterID string) {
	page, err := h.backend.ProfileCardsPage(r.Context(), shelf, afterID)
	if err != nil {
		h.backendError(w, err)
		return
	}
	if shelf == application.ProfileShelfAll {
		writeJSON(w, http.StatusOK, map[string]any{"profiles": page.Profiles, "archived_count": page.ArchivedCount})
		return
	}
	writeJSON(w, http.StatusOK, page)
}

// listProfileShelf reads one shelf of the library. The shelf is a path segment
// for the same reason the cursor is: a query string is refused before routing.
// Only the two shelves a profile can be on are addressable; "all" is the
// unfiltered listing's own address.
func (h *handler) listProfileShelf(w http.ResponseWriter, r *http.Request, shelf, afterID string) {
	switch application.ProfileShelf(shelf) {
	case application.ProfileShelfActive, application.ProfileShelfArchived:
		h.listProfilePage(w, r, application.ProfileShelf(shelf), afterID)
	default:
		h.backendError(w, application.ErrNotFound)
	}
}

func (h *handler) getProfile(w http.ResponseWriter, r *http.Request, id string) {
	profile, err := h.backend.Profile(r.Context(), id)
	if err != nil {
		h.backendError(w, err)
		return
	}
	outputs, err := h.backend.OutputCards(r.Context(), id)
	if err != nil {
		h.backendError(w, err)
		return
	}
	schedule, err := h.backend.ProfileSchedule(r.Context(), profile)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"profile":            profile,
		"outputs":            outputs,
		"resolved":           h.backend.ResolvedLists(profile),
		"missing_categories": h.backend.MissingCategories(profile),
		"schedule":           schedule,
	})
}

// updateProfile replaces a profile's name and composition. It is a POST rather than
// a PUT because the mutation guard this transport enforces is written for one
// verb, and adding a second would widen it for no gain.
func (h *handler) updateProfile(w http.ResponseWriter, r *http.Request, id string) {
	var request struct {
		Name string `json:"name"`
		application.ProfileComposition
	}
	if !decodeJSONLimit(w, r, &request, maxProfileCompositionJSONBytes) {
		return
	}
	profile, err := h.backend.UpdateProfile(r.Context(), id, request.Name, request.ProfileComposition)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"profile": profile})
}

// setProfileArchived takes a profile off the shelf or puts it back. The reply is the
// profile, so the caller reads the resulting state rather than assuming the verb
// it sent was the state it got.
func (h *handler) setProfileArchived(w http.ResponseWriter, r *http.Request, id string, archived bool) {
	if !decodeEmpty(w, r) {
		return
	}
	act := h.backend.RestoreProfile
	if archived {
		act = h.backend.ArchiveProfile
	}
	profile, err := act(r.Context(), id)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"profile": profile})
}

// updateProfileSchedule records a profile's own rule. An empty interval is not a
// missing value: it is the profile going back to following the service-wide
// default, which is a different statement from naming the default's value.
func (h *handler) updateProfileSchedule(w http.ResponseWriter, r *http.Request, id string) {
	var request struct {
		RefreshInterval application.RefreshInterval `json:"refresh_interval"`
	}
	if !decodeJSON(w, r, &request) {
		return
	}
	profile, err := h.backend.SetProfileRefreshInterval(r.Context(), id, request.RefreshInterval)
	if err != nil {
		h.backendError(w, err)
		return
	}
	schedule, err := h.backend.ProfileSchedule(r.Context(), profile)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"profile": profile, "schedule": schedule})
}

// addOutput binds a profile to one format. It has no credential yet: the build
// profile issues the subscription only after a valid artifact is published.
func (h *handler) addOutput(w http.ResponseWriter, r *http.Request, profileID string) {
	var request struct {
		TargetID string `json:"target_id"`
	}
	if !decodeJSON(w, r, &request) {
		return
	}
	created, err := h.backend.AddOutput(r.Context(), profileID, request.TargetID)
	if err != nil {
		if errors.Is(err, application.ErrOutputExists) {
			writeJSON(w, http.StatusConflict, map[string]any{"output": created.Output, "error": "output exists"})
			return
		}
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"output": created.Output})
}

func (h *handler) getOutput(w http.ResponseWriter, r *http.Request, id string) {
	output, err := h.backend.Output(r.Context(), id)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, output)
}

// setOutputDevice changes only where future automatic deliveries go. An empty
// identity detaches the device while the output, subscription and immutable
// artifact history stay intact.
func (h *handler) setOutputDevice(w http.ResponseWriter, r *http.Request, id string) {
	var request struct {
		DeviceID string `json:"device_id"`
	}
	if !decodeJSON(w, r, &request) {
		return
	}
	output, err := h.backend.SetOutputDevice(r.Context(), id, request.DeviceID)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"output": output})
}

func (h *handler) refresh(w http.ResponseWriter, r *http.Request, id string) {
	if !decodeEmpty(w, r) {
		return
	}
	summaries, err := h.backend.Refresh(r.Context(), id)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"refresh": summaries})
}

func (h *handler) build(w http.ResponseWriter, r *http.Request, id string) {
	if !decodeEmpty(w, r) {
		return
	}
	result, err := h.backend.Build(r.Context(), id)
	if err != nil {
		h.backendError(w, err)
		return
	}
	token, err := h.backend.IssueSubscription(r.Context(), id)
	if err != nil && !errors.Is(err, application.ErrSubscriptionExists) {
		h.backendError(w, err)
		return
	}
	response := struct {
		application.SafePublishedBuild
		SubscriptionURL string `json:"subscription_url,omitempty"`
	}{SafePublishedBuild: result.SafeProjection()}
	if token != "" {
		response.SubscriptionURL = h.origin + "/v1/subscriptions/" + token
	}
	writeJSON(w, http.StatusOK, response)
}

// deleteProfile retires an archived profile (ADR 0051). The reply states which
// profile and when, so a caller never has to read back an object that no
// longer answers. With remove_from_devices it first removes what the profile's
// formats delivered to devices (ADR 0060).
func (h *handler) deleteProfile(w http.ResponseWriter, r *http.Request, id string) {
	cleanDevices, ok := decodeRetirement(w, r)
	if !ok {
		return
	}
	if cleanDevices {
		retirement, err := h.backend.DeleteProfileCleaningDevices(r.Context(), id)
		if err != nil {
			h.retirementError(w, "profiles.delete", err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "deleted_at": retirement.RetiredAt, "device_cleanup": cleanupList(retirement.Cleanups)})
		return
	}
	deletedAt, err := h.backend.DeleteProfile(r.Context(), id)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "deleted_at": deletedAt})
}

// removeOutput retires one format of a profile that is still on the shelf,
// first removing what it delivered to devices when remove_from_devices asks.
func (h *handler) removeOutput(w http.ResponseWriter, r *http.Request, id string) {
	cleanDevices, ok := decodeRetirement(w, r)
	if !ok {
		return
	}
	if cleanDevices {
		retirement, err := h.backend.RemoveOutputCleaningDevices(r.Context(), id)
		if err != nil {
			h.retirementError(w, "outputs.remove", err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "removed_at": retirement.RetiredAt, "device_cleanup": cleanupList(retirement.Cleanups)})
		return
	}
	removedAt, err := h.backend.RemoveOutput(r.Context(), id)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "removed_at": removedAt})
}

// reissueSubscription answers with the new link in the same field the first
// publication used. This reply is the only place the new token ever appears.
func (h *handler) reissueSubscription(w http.ResponseWriter, r *http.Request, id string) {
	if !decodeEmpty(w, r) {
		return
	}
	token, err := h.backend.ReissueSubscription(r.Context(), id)
	if err != nil {
		h.backendError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"subscription_url": h.origin + "/v1/subscriptions/" + token})
}
