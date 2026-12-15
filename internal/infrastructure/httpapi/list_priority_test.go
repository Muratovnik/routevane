package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestDefaultPriorityRequestCoversTheWholeCatalog(t *testing.T) {
	priority := make([]string, 1000)
	for i := range priority {
		priority[i] = fmt.Sprintf("l%03d", 999-i) + strings.Repeat("z", 59)
	}
	encode := func(ids []string) string {
		t.Helper()
		body, err := json.Marshal(map[string][]string{"default_priority": ids})
		if err != nil {
			t.Fatal(err)
		}
		return string(body)
	}
	body := encode(priority)
	if len(body) != 66_022 {
		t.Fatalf("maximum catalog order takes %d bytes", len(body))
	}
	for _, size := range []int{64 << 10, 64<<10 + 1, len(body), 128 << 10, 128<<10 + 1} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			want := priority
			if size < len(body) {
				// Shorten one slug to hit each side of the old request limit.
				want = slices.Clone(priority[:993])
				shorten := len(encode(want)) - size
				want[0] = want[0][:len(want[0])-shorten]
			} else if size > len(body) {
				want = slices.Clone(priority)
				for i := range 128 {
					want = append(want, fmt.Sprintf("custom-%016x", i))
				}
			}
			request := encode(want)
			request = strings.Repeat(" ", size-len(request)) + request
			backend := testBackend()
			backend.defaultPriority = []string{"original"}
			server, err := New("http://127.0.0.1:8765", backend, nil)
			if err != nil {
				t.Fatal(err)
			}
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, mutationRequest(t, "/v1/lists/priority", request))
			if size > 128<<10 {
				if response.Code != http.StatusRequestEntityTooLarge || !slices.Equal(backend.defaultPriority, []string{"original"}) {
					t.Fatalf("oversized priority status=%d stored=%d", response.Code, len(backend.defaultPriority))
				}
				return
			}
			if response.Code != http.StatusOK || !slices.Equal(backend.defaultPriority, want) || strings.TrimSpace(response.Body.String()) != encode(want) {
				t.Fatalf("priority status=%d stored=%d want=%d", response.Code, len(backend.defaultPriority), len(want))
			}
		})
	}
}
