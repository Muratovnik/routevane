package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Muratovnik/routevane/internal/application"
)

func TestLibraryCapacityRefusalNamesTheAtomicEditLimit(t *testing.T) {
	w := httptest.NewRecorder()
	writeBackendError(w, fmt.Errorf("write failed: %w", application.LibraryCapacityError{
		Resource: "memberships", Projected: 16385, Maximum: 16384,
	}))
	var body struct {
		Code      string `json:"code"`
		Resource  string `json:"resource"`
		Projected int    `json:"projected"`
		Maximum   int    `json:"maximum"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusUnprocessableEntity || body.Code != "library_capacity_limit" || body.Resource != "memberships" || body.Projected != 16385 || body.Maximum != 16384 {
		t.Fatalf("refusal lost its stable limit contract: status=%d body=%s", w.Code, w.Body.String())
	}
}
