// Routing lives in its own file because it is one contract with three parts —
// which path resolves to which name, which methods that name answers, and which
// handler owns it — and those parts are only correct while they stay together.
package httpapi

import (
	"net/http"
	"path"
	"slices"
	"strings"
	"time"
)

// writeDeadlineSlack is the margin between a route's own budget and the write
// deadline, so the handler's context expires first and answers with its own
// error instead of having the connection cut underneath it.
const writeDeadlineSlack = 10 * time.Second

// routeUI and routeStatus are the two routes no request path names directly:
// the control surface answers whatever the API does not, and the root belongs
// to whichever of the two this build carries.
const (
	routeUI     = "ui"
	routeStatus = "status"
	// routeDeploy is also named by the refusal log the deploy handler writes.
	routeDeploy = "artifacts.deploy"
)

// routeSpec is everything the transport knows about one route: which path it
// answers on, which methods it answers, how long it may take, and which handler
// owns it.
//
// One table replaces three parallel switches over the same route names. That is
// not tidiness: a name that the path parser could produce but no handler owned
// used to answer an empty 200, and the only thing preventing it was that three
// places happened to agree.
type routeSpec struct {
	// path is the pattern net/http's router matches this route by. Identifiers
	// are named wildcards, so the handler reads them back by name instead of
	// counting segments.
	path string
	// methods are the methods this route answers, in the order the Allow header
	// should list them.
	methods []string
	// timeout overrides the default request budget. Zero means the default.
	timeout time.Duration
	handle  func(h *handler, w http.ResponseWriter, r *http.Request)
}

func (s routeSpec) allows(method string) bool {
	return slices.Contains(s.methods, method)
}

func (s routeSpec) allowHeader() string { return strings.Join(s.methods, ", ") }

var (
	readMethods  = []string{http.MethodGet}
	writeMethods = []string{http.MethodPost}
	// collectionMethods belong to a path that reads and creates through one
	// address: GET lists what is there, POST adds to it.
	collectionMethods = []string{http.MethodGet, http.MethodPost}
	uiMethods         = []string{http.MethodGet, http.MethodHead}
)

// routes owns every route this transport answers. A path that no entry here
// claims is a 404, so adding a path without an owner cannot ship as a silent
// success.
var routes = map[string]routeSpec{
	"config-transfer.export": {path: "/v1/config-transfer/export", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.exportConfigTransfer(w, r)
	}},
	"config-transfer.preview": {path: "/v1/config-transfer/preview", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.previewConfigTransfer(w, r)
	}},
	"config-transfer.apply": {path: "/v1/config-transfer/apply", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.applyConfigTransfer(w, r)
	}},
	// The control surface answers every path the API does not claim, which is
	// why its pattern is the catch-all. Whether a given path is one of its
	// pages is decided before the route is entered.
	routeUI: {path: "/", methods: uiMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.serveUI(w, r)
	}},
	routeStatus: {path: "/{$}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.status(w, r)
	}},
	"health": {path: "/health", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "version": h.version})
	}},
	"lists.collection": {path: "/v1/lists", methods: collectionMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			h.createCustomList(w, r)
			return
		}
		priority, err := h.backend.DefaultPriority(r.Context())
		if err != nil {
			h.backendError(w, err)
			return
		}
		details, err := h.backend.ListDetailsWithFreshness(r.Context())
		if err != nil {
			h.backendError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"lists": h.backend.Lists(), "list_details": details, "categories": h.backend.Categories(), "default_priority": priority})
	}},
	"lists.inspect": {path: "/v1/lists/inspect", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) { h.inspectImport(w, r) }},
	"lists.priority": {path: "/v1/lists/priority", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.setDefaultPriority(w, r)
	}},
	"lists.preview": {path: "/v1/lists/{id}/preview", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.previewList(w, r, r.PathValue("id"))
	}},
	"lists.update": {path: "/v1/lists/{id}/update", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.updateCustomList(w, r, r.PathValue("id"))
	}},
	"lists.remove": {path: "/v1/lists/{id}/remove", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.removeList(w, r, r.PathValue("id"))
	}},
	"lists.contents": {path: "/v1/lists/{id}/contents", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.listContents(w, r, r.PathValue("id"))
	}},
	"lists.refresh": {path: "/v1/lists/{id}/refresh", methods: writeMethods, timeout: refreshRequestTimeout, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.refreshList(w, r, r.PathValue("id"))
	}},
	"lists.sources": {path: "/v1/lists/{id}/sources", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.addListSource(w, r, r.PathValue("id"))
	}},
	"lists.sources.update": {path: "/v1/lists/{id}/sources/{source}/update", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.updateListSource(w, r, r.PathValue("id"), r.PathValue("source"))
	}},
	"lists.sources.remove": {path: "/v1/lists/{id}/sources/{source}/remove", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.removeListSource(w, r, r.PathValue("id"), r.PathValue("source"))
	}},
	"lists.domains": {path: "/v1/lists/{id}/domains", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.setListValues(w, r, r.PathValue("id"))
	}},
	// Categories have no listing of their own: GET /v1/lists already answers
	// with the merged categories beside the lists they carry, and a second
	// address for the same document would be a second thing to keep in step.
	"categories.create": {path: "/v1/categories", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.createCategory(w, r)
	}},
	"categories.update": {path: "/v1/categories/{id}/update", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.updateCategory(w, r, r.PathValue("id"))
	}},
	"categories.remove": {path: "/v1/categories/{id}/remove", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.removeCategory(w, r, r.PathValue("id"))
	}},
	"targets": {path: "/v1/targets", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"targets": h.backend.Targets()})
	}},
	"export-formats": {path: "/v1/export-formats", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"formats": h.backend.ExportFormats()})
	}},
	"deployments.targets": {path: "/v1/deployments/targets", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"targets": h.backend.DeployableTargets()})
	}},
	routeDeploy: {path: "/v1/artifacts/{id}/deploy", methods: writeMethods, timeout: deployRequestTimeout, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.deploy(w, r, r.PathValue("id"))
	}},
	"deployments.attempt": {path: "/v1/deployment-attempts/{id}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.deploymentAttempt(w, r, r.PathValue("id"))
	}},
	"artifacts.get": {path: "/v1/artifacts/{id}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.artifact(w, r, r.PathValue("id"))
	}},
	"devices.collection": {path: "/v1/devices", methods: collectionMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			h.createDevice(w, r)
			return
		}
		h.listDevices(w, r, "")
	}},
	"devices.page": {path: "/v1/device-page/{cursor}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.listDevices(w, r, r.PathValue("cursor"))
	}},
	"devices.update": {path: "/v1/devices/{id}/update", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.updateDevice(w, r, r.PathValue("id"))
	}},
	"devices.forget": {path: "/v1/devices/{id}/forget", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.forgetDevice(w, r, r.PathValue("id"))
	}},
	"devices.credential": {path: "/v1/devices/{id}/credential", methods: writeMethods, timeout: credentialRequestTimeout, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.saveDeviceCredential(w, r, r.PathValue("id"))
	}},
	"devices.credential.remove": {path: "/v1/devices/{id}/credential/remove", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.removeDeviceCredential(w, r, r.PathValue("id"))
	}},
	"devices.autodelivery": {path: "/v1/devices/{id}/auto-delivery", methods: writeMethods, timeout: credentialRequestTimeout, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.autoDelivery(w, r, r.PathValue("id"))
	}},
	"settings.get": {path: "/v1/settings", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.settings(w, r)
	}},
	"settings.update": {path: "/v1/settings/update", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.updateSettings(w, r)
	}},
	"profiles.collection": {path: "/v1/profiles", methods: collectionMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			h.createProfile(w, r)
			return
		}
		h.listProfiles(w, r)
	}},
	// A shelf is one half of the library: the profiles on it, newest first, and
	// the count of archived ones whichever half is read. The literal prefix keeps
	// both routes clear of the identifier forms below.
	"profiles.shelf": {path: "/v1/profile-shelf/{shelf}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.listProfileShelf(w, r, r.PathValue("shelf"), "")
	}},
	"profiles.shelf.page": {path: "/v1/profile-shelf/{shelf}/{cursor}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.listProfileShelf(w, r, r.PathValue("shelf"), r.PathValue("cursor"))
	}},
	// The forecast is a POST because it carries a composition in its body, not
	// because it changes anything: it creates no profile, output, attempt, or
	// artifact, and it answers on the default budget like every other screen.
	//
	// Its literal path is more specific than the identifier form below, so no
	// stored profile can shadow it and "preview" is never read as a profile id.
	"profiles.preview": {path: "/v1/profiles/preview", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.previewComposition(w, r)
	}},
	"profiles.get": {path: "/v1/profiles/{id}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.getProfile(w, r, r.PathValue("id"))
	}},
	"profiles.update": {path: "/v1/profiles/{id}/update", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.updateProfile(w, r, r.PathValue("id"))
	}},
	"profiles.archive": {path: "/v1/profiles/{id}/archive", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.setProfileArchived(w, r, r.PathValue("id"), true)
	}},
	"profiles.restore": {path: "/v1/profiles/{id}/restore", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.setProfileArchived(w, r, r.PathValue("id"), false)
	}},
	// Deletion is the step after archival, and the one route that retires a
	// profile for good (ADR 0051). It is a POST like every other verb here.
	"profiles.delete": {path: "/v1/profiles/{id}/delete", methods: writeMethods, timeout: cleanupRequestTimeout, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.deleteProfile(w, r, r.PathValue("id"))
	}},
	// What the profile's formats delivered to devices, read from the ownership
	// ledgers, so the deletion dialog can say what stays or would be removed.
	"profiles.device-objects": {path: "/v1/profiles/{id}/device-objects", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.deviceObjects(w, r, h.backend.ProfileDeviceObjects, r.PathValue("id"))
	}},
	"profiles.schedule": {path: "/v1/profiles/{id}/schedule", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.updateProfileSchedule(w, r, r.PathValue("id"))
	}},
	"profiles.outputs": {path: "/v1/profiles/{id}/outputs", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.addOutput(w, r, r.PathValue("id"))
	}},
	"profiles.refresh": {path: "/v1/profiles/{id}/refresh", methods: writeMethods, timeout: profileRefreshRequestTimeout, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.refresh(w, r, r.PathValue("id"))
	}},
	"profiles.export": {path: "/v1/profiles/{id}/export", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.exportProfile(w, r, r.PathValue("id"))
	}},
	"outputs.get": {path: "/v1/outputs/{id}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.getOutput(w, r, r.PathValue("id"))
	}},
	"outputs.build": {path: "/v1/outputs/{id}/build", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.build(w, r, r.PathValue("id"))
	}},
	"outputs.device": {path: "/v1/outputs/{id}/device", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.setOutputDevice(w, r, r.PathValue("id"))
	}},
	"outputs.remove": {path: "/v1/outputs/{id}/remove", methods: writeMethods, timeout: cleanupRequestTimeout, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.removeOutput(w, r, r.PathValue("id"))
	}},
	"outputs.device-objects": {path: "/v1/outputs/{id}/device-objects", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.deviceObjects(w, r, h.backend.OutputDeviceObjects, r.PathValue("id"))
	}},
	"outputs.subscription.reissue": {path: "/v1/outputs/{id}/subscription/reissue", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.reissueSubscription(w, r, r.PathValue("id"))
	}},
	"outputs.fqdn-prefix": {path: "/v1/outputs/{id}/fqdn-prefix", methods: []string{http.MethodPut}, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.setOutputFQDNPrefix(w, r, r.PathValue("id"))
	}},
	"outputs.import-fqdn-group": {path: "/v1/outputs/{id}/import-fqdn-group", methods: writeMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.importFQDNGroup(w, r, r.PathValue("id"))
	}},
	"outputs.fqdn-reject": {path: "/v1/outputs/{id}/fqdn-reject", methods: []string{http.MethodPut}, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.setOutputFQDNReject(w, r, r.PathValue("id"))
	}},
	"outputs.keep-addresses": {path: "/v1/outputs/{id}/keep-addresses", methods: []string{http.MethodPut}, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.setOutputKeepAddresses(w, r, r.PathValue("id"))
	}},
	"subscriptions.get": {path: "/v1/subscriptions/{id}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.subscription(w, r, r.PathValue("id"))
	}},
	"snapshots.get": {path: "/v1/snapshots/{id}", methods: readMethods, handle: func(h *handler, w http.ResponseWriter, r *http.Request) {
		h.snapshot(w, r, r.PathValue("id"))
	}},
}

// newRouteMux registers every route in the table on one net/http router.
// Matching, precedence between a literal and an identifier, and reading an
// identifier back out of a path all belong to the standard library; the table
// keeps only what the transport adds to them.
//
// The route name is the seam: production enters the shared request pipeline
// with it, and the ledger test resolves paths through this same router.
func newRouteMux(enter func(route string) http.Handler) *http.ServeMux {
	mux := http.NewServeMux()
	for route, spec := range routes {
		mux.Handle(spec.path, enter(route))
	}
	return mux
}

// canonicalPath is net/http's own path canonicalization. A path that differs
// from it is one the router would answer with a redirect, and this transport
// issues none.
func canonicalPath(requestPath string) string {
	cleaned := path.Clean(requestPath)
	if strings.HasSuffix(requestPath, "/") && cleaned != "/" {
		cleaned += "/"
	}
	return cleaned
}
