package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/Muratovnik/routevane/internal/application"
)

type failedTransferExportBackend struct {
	*fakeBackend
	err error
}

func (f *failedTransferExportBackend) ExportConfigTransfer(context.Context) ([]byte, error) {
	return nil, f.err
}

func TestConfigTransferExportPreservesSafeErrors(t *testing.T) {
	for _, test := range []struct {
		name   string
		err    error
		status int
		body   map[string]string
	}{
		{
			name:   "catalog source disappeared",
			err:    fmt.Errorf("export snapshot: %w", application.NewTransferError("source_missing", "tunings[0].disabled_sources[0]")),
			status: http.StatusUnprocessableEntity,
			body:   map[string]string{"error": "configuration transfer failed", "code": "config_transfer_source_missing", "path": "tunings[0].disabled_sources[0]"},
		},
		{
			name:   "storage detail stays private",
			err:    errors.New("private database path and driver detail"),
			status: http.StatusInternalServerError,
			body:   map[string]string{"error": "configuration transfer failed", "code": "config_transfer_storage_failed"},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			server, err := New("http://127.0.0.1:8765", &failedTransferExportBackend{fakeBackend: testBackend(), err: test.err}, nil)
			if err != nil {
				t.Fatal(err)
			}
			request := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8765/v1/config-transfer/export", nil)
			request.RemoteAddr = "127.0.0.1:54321"
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, request)
			var body map[string]string
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != test.status || !reflect.DeepEqual(body, test.body) {
				t.Fatalf("export=%d %s err=%v", response.Code, response.Body.String(), err)
			}
			if response.Header().Get("Content-Disposition") != "" {
				t.Fatal("a failed export was offered as a downloadable configuration")
			}
		})
	}
}
