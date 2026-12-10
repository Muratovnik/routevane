//go:build routevane_testmode

package httpapi

import (
	"net/http"
	"os"
)

// The fixture compares this launch identifier with the one it gave its child.
// It distinguishes parallel instances of the same UI build, including restarts.
func withFixtureIdentity(h http.Handler) http.Handler {
	id := os.Getenv("ROUTEVANE_FIXTURE_ID")
	if id == "" {
		return h
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Routevane-Fixture-ID", id)
		h.ServeHTTP(w, r)
	})
}
