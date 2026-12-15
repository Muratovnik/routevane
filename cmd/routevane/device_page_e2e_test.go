package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/application"
	"github.com/Muratovnik/routevane/internal/infrastructure/sqlite"
)

func TestServeConnectionRegistryContinuesThroughEveryStoredCard(t *testing.T) {
	data := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(data, 0o700); err != nil {
		t.Fatal(err)
	}
	store, err := sqlite.Open(t.Context(), data)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 9, 1, 12, 0, 0, 0, time.UTC)
	// A restored registry can contain hundreds of registrations with one
	// creation timestamp. Neither startup nor reading these cards contacts them.
	for i := 401; i > 0; i-- {
		device := application.Device{ID: fmt.Sprintf("%032x", i), TargetID: "keenetic", Name: fmt.Sprintf("Card %d", i), Address: "http://192.0.2.1", Account: "synthetic", Interface: "Wireguard0", CreatedAt: now, UpdatedAt: now}
		if err := store.CreateDevice(t.Context(), device); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}
	catalog := filepath.Join("..", "..", "testdata", "expiry", "catalog")
	origin, cancel, done, stderr := startServeServer(t, catalog, data, runtimeDeps{})
	defer func() {
		cancel()
		if code := <-done; code != 0 {
			t.Fatalf("serve code=%d: %s", code, stderr.String())
		}
	}()
	path := "/v1/devices"
	seen := 0
	for _, size := range []int{200, 200, 1} {
		reply := httpGet(t, origin+path, nil)
		var page struct {
			Devices   []application.DeviceCard `json:"devices"`
			Available *bool                    `json:"secret_store_available"`
			Next      *string                  `json:"next"`
		}
		if reply.status != http.StatusOK || json.Unmarshal(reply.body, &page) != nil || len(page.Devices) != size || page.Available == nil {
			t.Fatalf("registry status=%d count=%d want=%d", reply.status, len(page.Devices), size)
		}
		for _, card := range page.Devices {
			seen++
			if card.ID != fmt.Sprintf("%032x", seen) || card.Name != fmt.Sprintf("Card %d", seen) || card.TargetTitle == "" || card.UsedBy == nil {
				t.Fatalf("wrong registration at position %d", seen)
			}
		}
		if seen == 401 {
			if page.Next != nil {
				t.Fatal("last page advertises a continuation")
			}
			break
		}
		if page.Next == nil || *page.Next != page.Devices[size-1].ID {
			t.Fatalf("missing continuation after %d", seen)
		}
		path = "/v1/device-page/" + *page.Next
	}
	for _, cursor := range []string{"invalid", strings.Repeat("a", 32)} {
		if got := httpGet(t, origin+"/v1/device-page/"+cursor, nil); got.status != http.StatusNotFound {
			t.Errorf("cursor %q status=%d", cursor, got.status)
		}
	}
	if reply := httpGet(t, origin+path+"?cursor=x", nil); reply.status == http.StatusOK {
		t.Fatal("accepted a query on a device page")
	}
}
