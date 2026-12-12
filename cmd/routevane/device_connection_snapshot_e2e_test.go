package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/application"
	"github.com/Muratovnik/routevane/internal/infrastructure/httpapi"
)

type snapshotDeviceRepository struct {
	application.DeviceRepository
	device application.Device
	writes int
}

func (s *snapshotDeviceRepository) Device(_ context.Context, id string) (application.Device, error) {
	if id != s.device.ID {
		return application.Device{}, application.ErrNotFound
	}
	return s.device, nil
}

func (s *snapshotDeviceRepository) UpdateDevice(_ context.Context, device application.Device) error {
	s.device = device
	s.writes++
	return nil
}

type snapshotSecretStore struct {
	keyedTestSecrets
	changes int
}

func (s *snapshotSecretStore) PutSecret(ctx context.Context, key, account, secret string) error {
	s.changes++
	return s.keyedTestSecrets.PutSecret(ctx, key, account, secret)
}

func (s *snapshotSecretStore) DeleteSecret(ctx context.Context, key string) error {
	s.changes++
	return s.keyedTestSecrets.DeleteSecret(ctx, key)
}

func TestDeviceMutationsRefuseAStaleConnectionSnapshot(t *testing.T) {
	const oldAddress, newAddress = "http://192.0.2.1", "http://192.0.2.2"
	tests := []struct {
		name   string
		path   string
		fields string
		check  bool
		enable bool
		kind   string
	}{
		{name: "save password", path: "credential", fields: `"credential":"test-secret"`, check: true},
		{name: "save token", path: "credential", fields: `"credential":"test-secret","credential_kind":"token"`, check: true, kind: "token"},
		{name: "enable with a saved credential", path: "auto-delivery", fields: `"enabled":true`, enable: true},
		{name: "enable and save a password", path: "auto-delivery", fields: `"enabled":true,"credential":"test-secret"`, enable: true, check: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			now := time.Date(2026, 10, 13, 12, 0, 0, 0, time.UTC)
			store := &snapshotDeviceRepository{device: application.Device{
				ID: strings.Repeat("a", 32), TargetID: "test-router", Name: "Router",
				Address: oldAddress, Account: "admin", Interface: "Wireguard0",
			}}
			secrets := &snapshotSecretStore{keyedTestSecrets: keyedTestSecrets{secrets: make(map[string]string)}}
			var checks []application.Connection
			testRouter := func(string) bool { return true }
			devices, err := application.NewDeviceService(application.DeviceConfig{
				Store: store, Secrets: secrets,
				Targets:    func() []application.TargetOption { return nil },
				Deployable: testRouter, NeedsCredential: testRouter, NeedsInterface: testRouter, SupportsToken: testRouter,
				ValidateStoredConnection: func(string, application.Connection) error { return nil },
				RetireManagedRoutes:      func(context.Context, string, application.Connection) error { return nil },
				CheckCredential: func(_ context.Context, _ string, connection application.Connection) error {
					checks = append(checks, connection)
					return nil
				},
				Clock: application.ClockFunc(func() time.Time { return now }), Entropy: rand.Reader,
			})
			if err != nil {
				t.Fatal(err)
			}
			const origin = "http://127.0.0.1:8765"
			server, err := httpapi.New(origin, serveBackend{devices: devices, deliveryGate: application.NewDeliveryGate()}, nil)
			if err != nil {
				t.Fatal(err)
			}
			post := func(operation, body string) (int, string) {
				t.Helper()
				request := httptest.NewRequest(http.MethodPost, origin+"/v1/devices/"+store.device.ID+"/"+operation, strings.NewReader(body))
				request.RemoteAddr = "127.0.0.1:54321"
				request.Header.Set("Content-Type", "application/json")
				request.Header.Set("X-Routevane-Request", "1")
				response := httptest.NewRecorder()
				server.Handler().ServeHTTP(response, request)
				return response.Code, response.Body.String()
			}
			withSnapshot := func(fields, address string) string {
				return `{` + fields + `,"expected_connection":{"device":"` + address + `","username":"admin","interface":"Wireguard0"}}`
			}
			if status, body := post("update", `{"name":"Router","address":"`+newAddress+`","account":"admin","interface":"Wireguard0"}`); status != http.StatusOK {
				t.Fatalf("edit connection: status=%d body=%s", status, body)
			}
			if !tt.check {
				if status, body := post("credential", `{"credential":"test-secret"}`); status != http.StatusOK {
					t.Fatalf("save a credential for the updated connection: status=%d body=%s", status, body)
				}
			}

			before, writes, changes, probes := store.device, store.writes, secrets.changes, len(checks)
			status, body := post(tt.path, withSnapshot(tt.fields, oldAddress))
			var reply struct {
				Error string `json:"error"`
			}
			if err := json.Unmarshal([]byte(body), &reply); err != nil || status != http.StatusUnprocessableEntity || reply.Error != "connection_invalid" {
				t.Errorf("stale snapshot: status=%d body=%s", status, body)
			}
			if store.device != before || store.writes != writes || secrets.changes != changes || len(checks) != probes {
				t.Errorf("stale snapshot changed the registry %d times, touched the vault %d times, probed %d times",
					store.writes-writes, secrets.changes-changes, len(checks)-probes)
			}
			if t.Failed() {
				return
			}

			if status, body := post(tt.path, withSnapshot(tt.fields, newAddress)); status != http.StatusOK ||
				store.device.AutoDeliver != tt.enable || !store.device.CredentialStored || store.device.CredentialKind != tt.kind {
				t.Fatalf("matching snapshot: status=%d body=%s device=%+v", status, body, store.device)
			}
			if tt.check {
				if len(checks) != probes+1 || checks[probes].URL != newAddress {
					t.Fatal("matching snapshot did not check the credential against the updated connection")
				}
			} else if len(checks) != probes {
				t.Fatal("enabling with a saved credential probed the router again")
			}
			if tt.enable {
				if status, body := post("auto-delivery", withSnapshot(`"enabled":false`, oldAddress)); status != http.StatusOK ||
					store.device.AutoDeliver || !store.device.CredentialStored {
					t.Fatalf("disable with a stale snapshot: status=%d body=%s device=%+v", status, body, store.device)
				}
			}
		})
	}
}
