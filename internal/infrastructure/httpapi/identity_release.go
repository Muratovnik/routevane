//go:build !routevane_testmode

package httpapi

import "net/http"

func withFixtureIdentity(h http.Handler) http.Handler { return h }
