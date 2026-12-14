package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestConfigTransferAfterLiveCategoryChanges(t *testing.T) {
	type preferences struct {
		Name        string              `json:"name"`
		Priority    []string            `json:"priority"`
		Exclusions  []string            `json:"exclusions"`
		ListDomains map[string][]string `json:"list_domains"`
	}
	type document struct {
		Profiles []preferences `json:"profiles"`
	}
	for _, change := range []string{"detach catalog list", "delete catalog list", "delete custom list", "empty category", "category excluded to empty"} {
		t.Run(change, func(t *testing.T) {
			catalog := writeAlphaBetaCatalog(t)
			now := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
			origin, cancel, done, stderr := startAlphaBetaServeServer(t, catalog, filepath.Join(t.TempDir(), "source"), now)
			defer func() {
				cancel()
				if code := <-done; code != 0 {
					t.Fatalf("source code=%d stderr=%s", code, stderr.String())
				}
			}()
			other := "beta"
			if change == "delete custom list" {
				var created struct {
					List struct {
						ID string `json:"id"`
					} `json:"list"`
				}
				body := postJSON(t, origin+"/v1/lists", `{"title":"Temporary list","domains":["temporary.example"]}`)
				if err := json.Unmarshal(body, &created); err != nil || created.List.ID == "" {
					t.Fatalf("created list=%s err=%v", body, err)
				}
				other = created.List.ID
			}
			var category struct {
				Category struct {
					ID string `json:"id"`
				} `json:"category"`
			}
			body := postJSON(t, origin+"/v1/categories", fmt.Sprintf(`{"title":"Live category","lists":["alpha",%q]}`, other))
			if err := json.Unmarshal(body, &category); err != nil || category.Category.ID == "" {
				t.Fatalf("category=%s err=%v", body, err)
			}
			createdProfile := postJSON(t, origin+"/v1/profiles", fmt.Sprintf(`{"name":"Ordered category","categories":[%q],"priority":[%q,"alpha"],"list_domains":{"alpha":["kept.example"],%q:["old.example"]}}`, category.Category.ID, other, other))
			var ordered struct {
				Profile struct {
					ID string `json:"id"`
				} `json:"profile"`
			}
			if err := json.Unmarshal(createdProfile, &ordered); err != nil || ordered.Profile.ID == "" {
				t.Fatalf("created profile=%s err=%v", createdProfile, err)
			}
			postJSON(t, origin+"/v1/profiles", fmt.Sprintf(`{"name":"Excluded member","categories":[%q],"exclusions":[%q]}`, category.Category.ID, other))
			switch change {
			case "detach catalog list":
				postJSON(t, origin+"/v1/categories/"+category.Category.ID+"/update", `{"lists":["alpha"]}`)
			case "empty category":
				postJSON(t, origin+"/v1/categories/"+category.Category.ID+"/update", `{"lists":[]}`)
			case "category excluded to empty":
				postJSON(t, origin+"/v1/categories/"+category.Category.ID+"/update", `{"lists":["beta"]}`)
			default:
				if removed := postGuardedBody(t, origin+"/v1/lists/"+other+"/remove", `{}`); removed.status != http.StatusNoContent {
					t.Fatalf("remove status=%d body=%s", removed.status, removed.body)
				}
			}
			before := httpGet(t, origin+"/v1/profiles/"+ordered.Profile.ID, nil)
			exported := httpGet(t, origin+"/v1/config-transfer/export", nil)
			if exported.status != http.StatusOK {
				t.Fatalf("export after live category change status=%d body=%s", exported.status, exported.body)
			}
			var portable document
			if err := json.Unmarshal(exported.body, &portable); err != nil || len(portable.Profiles) != 2 {
				t.Fatalf("export=%s err=%v", exported.body, err)
			}
			deleted := strings.HasPrefix(change, "delete")
			for _, profile := range portable.Profiles {
				wantPriority := []string{"alpha"}
				wantDomains := map[string][]string{"alpha": {"kept.example"}}
				if profile.Name == "Ordered category" && !deleted {
					wantPriority = []string{"beta", "alpha"}
					wantDomains["beta"] = []string{"old.example"}
				}
				if !reflect.DeepEqual(profile.Priority, wantPriority) {
					t.Fatalf("exported priority=%v", profile.Priority)
				}
				if profile.Name == "Ordered category" && !reflect.DeepEqual(profile.ListDomains, wantDomains) {
					t.Fatalf("exported overrides=%v", profile.ListDomains)
				}
				if profile.Name == "Excluded member" && (deleted && len(profile.Exclusions) != 0 || !deleted && !reflect.DeepEqual(profile.Exclusions, []string{"beta"})) {
					t.Fatalf("exported exclusions=%v", profile.Exclusions)
				}
			}
			after := httpGet(t, origin+"/v1/profiles/"+ordered.Profile.ID, nil)
			if before.status != http.StatusOK || after.status != http.StatusOK || string(before.body) != string(after.body) {
				t.Fatalf("export changed the source profile: before=%s after=%s", before.body, after.body)
			}
			destinationData := filepath.Join(t.TempDir(), "destination")
			func() {
				destination, stopDestination, destinationDone, destinationStderr := startAlphaBetaServeServer(t, catalog, destinationData, now)
				defer func() {
					stopDestination()
					if code := <-destinationDone; code != 0 {
						t.Fatalf("destination before reopen code=%d stderr=%s", code, destinationStderr.String())
					}
				}()
				var preview struct {
					Digest string `json:"digest"`
				}
				body = postJSON(t, destination+"/v1/config-transfer/preview", string(exported.body))
				if err := json.Unmarshal(body, &preview); err != nil || preview.Digest == "" {
					t.Fatalf("preview=%s err=%v", body, err)
				}
				postConfigTransfer(t, destination+"/v1/config-transfer/apply", string(exported.body), preview.Digest)
			}()
			destination, stopDestination, destinationDone, destinationStderr := startAlphaBetaServeServer(t, catalog, destinationData, now)
			defer func() {
				stopDestination()
				if code := <-destinationDone; code != 0 {
					t.Fatalf("destination code=%d stderr=%s", code, destinationStderr.String())
				}
			}()
			copied := httpGet(t, destination+"/v1/config-transfer/export", nil)
			if copied.status != http.StatusOK {
				t.Fatalf("re-export status=%d body=%s", copied.status, copied.body)
			}
			var roundtrip document
			if err := json.Unmarshal(copied.body, &roundtrip); err != nil || len(roundtrip.Profiles) != len(portable.Profiles) {
				t.Fatalf("reopened export=%s err=%v", copied.body, err)
			}
			wantPreferences := map[string]preferences{}
			for _, profile := range portable.Profiles {
				wantPreferences[profile.Name] = profile
			}
			for _, profile := range roundtrip.Profiles {
				if want, ok := wantPreferences[profile.Name]; !ok || !reflect.DeepEqual(profile, want) {
					t.Fatalf("reopened preferences=%#v, want=%#v", profile, want)
				}
				delete(wantPreferences, profile.Name)
			}
			if !deleted {
				profiles := httpGet(t, destination+"/v1/profiles", nil)
				var cards struct {
					Profiles []struct{ ID, Name string } `json:"profiles"`
				}
				if err := json.Unmarshal(profiles.body, &cards); err != nil {
					t.Fatal(err)
				}
				if profiles.status != http.StatusOK || len(cards.Profiles) != 2 {
					t.Fatalf("imported profiles=%s status=%d", profiles.body, profiles.status)
				}
				restored := false
				for _, card := range cards.Profiles {
					detail := httpGet(t, destination+"/v1/profiles/"+card.ID, nil)
					var stored struct {
						Profile struct {
							Name        string              `json:"name"`
							Categories  []string            `json:"categories"`
							ListDomains map[string][]string `json:"list_domains"`
						} `json:"profile"`
						Resolved []string `json:"resolved"`
					}
					if err := json.Unmarshal(detail.body, &stored); err != nil {
						t.Fatal(err)
					}
					if stored.Profile.Name != "Ordered category" {
						continue
					}
					restored = true
					if len(stored.Profile.Categories) != 1 {
						t.Fatalf("imported category refs=%v", stored.Profile.Categories)
					}
					postJSON(t, destination+"/v1/categories/"+stored.Profile.Categories[0]+"/update", `{"lists":["alpha","beta"]}`)
					detail = httpGet(t, destination+"/v1/profiles/"+card.ID, nil)
					stored.Profile.ListDomains = nil
					if err := json.Unmarshal(detail.body, &stored); err != nil {
						t.Fatal(err)
					}
					if !reflect.DeepEqual(stored.Resolved, []string{"beta", "alpha"}) || !reflect.DeepEqual(stored.Profile.ListDomains["beta"], []string{"old.example"}) {
						t.Fatalf("restored member lost its authored order or override: %s", detail.body)
					}
				}
				if !restored {
					t.Fatal("imported ordered profile is missing")
				}
			}
		})
	}
}

func TestConfigTransferLegacyPrioritySurvivesApplyAndReopen(t *testing.T) {
	for _, version := range []string{"config-transfer-v1.2", "config-transfer-v1.3", "config-transfer-v1.4"} {
		t.Run(version, func(t *testing.T) {
			catalog := writeAlphaBetaCatalog(t)
			data := filepath.Join(t.TempDir(), "data")
			deps := runtimeDeps{Now: func() time.Time { return time.Date(2026, 9, 4, 12, 0, 0, 0, time.UTC) }}
			func() {
				origin, cancel, done, stderr := startServeServer(t, catalog, data, deps)
				defer func() {
					cancel()
					if code := <-done; code != 0 {
						t.Fatalf("first server code=%d stderr=%s", code, stderr.String())
					}
				}()
				exported := httpGet(t, origin+"/v1/config-transfer/export", nil)
				if exported.status != http.StatusOK {
					t.Fatalf("export status=%d body=%s", exported.status, exported.body)
				}
				var document map[string]any
				if err := json.Unmarshal(exported.body, &document); err != nil {
					t.Fatal(err)
				}
				settings, ok := document["settings"].(map[string]any)
				if !ok {
					t.Fatalf("exported settings=%#v", document["settings"])
				}
				settings["default_priority"] = []string{"beta", "alpha"}
				document["version"] = version
				if version != "config-transfer-v1.4" {
					document["custom_services"] = document["custom_lists"]
					document["routes"] = document["profiles"]
					delete(document, "custom_lists")
					delete(document, "profiles")
				}
				payload, err := json.Marshal(document)
				if err != nil {
					t.Fatal(err)
				}
				previewBody := postJSON(t, origin+"/v1/config-transfer/preview", string(payload))
				var preview struct {
					Digest string `json:"digest"`
				}
				if err := json.Unmarshal(previewBody, &preview); err != nil || preview.Digest == "" {
					t.Fatalf("preview=%s err=%v", previewBody, err)
				}
				postConfigTransfer(t, origin+"/v1/config-transfer/apply", string(payload), preview.Digest)
			}()

			origin, cancel, done, stderr := startServeServer(t, catalog, data, deps)
			defer func() {
				cancel()
				if code := <-done; code != 0 {
					t.Fatalf("reopened server code=%d stderr=%s", code, stderr.String())
				}
			}()
			want := []string{"beta", "alpha"}
			if version == "config-transfer-v1.2" {
				// The priority field was introduced in v1.3. Older documents
				// continue to use the canonical catalog fallback.
				want = []string{"alpha", "beta"}
			}
			response := httpGet(t, origin+"/v1/lists", nil)
			var library struct {
				Priority []string `json:"default_priority"`
			}
			if err := json.Unmarshal(response.body, &library); err != nil || response.status != http.StatusOK || !reflect.DeepEqual(library.Priority, want) {
				t.Fatalf("reopened library status=%d priority=%v want=%v err=%v", response.status, library.Priority, want, err)
			}
			created := postJSON(t, origin+"/v1/profiles", `{"name":"After import","lists":["alpha","beta"]}`)
			var profile struct {
				Profile struct {
					Priority []string `json:"priority"`
				} `json:"profile"`
			}
			if err := json.Unmarshal(created, &profile); err != nil || !reflect.DeepEqual(profile.Profile.Priority, want) {
				t.Fatalf("new profile priority=%v want=%v body=%s err=%v", profile.Profile.Priority, want, created, err)
			}
		})
	}
}

func TestConfigTransferPreservesFullPriorityAfterMembershipReplacement(t *testing.T) {
	for _, count := range []int{128, 129} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			catalog := writeAlphaBetaCatalog(t)
			origin, cancel, done, stderr := startAlphaBetaServeServer(t, catalog, filepath.Join(t.TempDir(), "data"), time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC))
			defer func() {
				cancel()
				if code := <-done; code != 0 {
					t.Fatalf("server code=%d stderr=%s", code, stderr.String())
				}
			}()
			lists := make([]map[string]any, 0, 128)
			priority := make([]string, 0, count)
			global := []string{"alpha", "beta"}
			memberships := []map[string]string{{"category_ref": "custom-category-1", "list_ref": "alpha", "state": "added"}}
			for i := 1; i <= 128; i++ {
				ref := fmt.Sprintf("custom-list-%d", i)
				lists = append(lists, map[string]any{"ref": ref, "title": fmt.Sprintf("List %d", i), "domains": []string{fmt.Sprintf("entry%d.example", i)}})
				priority = append(priority, ref)
				global = append(global, ref)
				if i != 1 {
					memberships = append(memberships, map[string]string{"category_ref": "custom-category-1", "list_ref": ref, "state": "added"})
				}
			}
			if count == 129 {
				priority = append(priority, "alpha")
			}
			payload, err := json.Marshal(map[string]any{
				"version": "config-transfer-v1.4", "settings": map[string]any{"refresh_interval": "off", "default_priority": global},
				"custom_lists": lists, "custom_categories": []map[string]string{{"ref": "custom-category-1", "title": "Live category"}},
				"memberships": memberships, "omitted_custom_sources": 0,
				"profiles": []map[string]any{{"ref": "profile-1", "name": "Full priority", "categories": []string{"custom-category-1"}, "priority": priority, "refresh_interval": "off"}},
			})
			if err != nil {
				t.Fatal(err)
			}
			preview := postGuardedBody(t, origin+"/v1/config-transfer/preview", string(payload))
			if count == 129 {
				if preview.status != http.StatusUnprocessableEntity {
					t.Fatalf("oversized priority preview status=%d body=%s", preview.status, preview.body)
				}
				return
			}
			var accepted struct {
				Digest string `json:"digest"`
			}
			if err := json.Unmarshal(preview.body, &accepted); err != nil || preview.status != http.StatusOK || accepted.Digest == "" {
				t.Fatalf("preview status=%d body=%s err=%v", preview.status, preview.body, err)
			}
			postConfigTransfer(t, origin+"/v1/config-transfer/apply", string(payload), accepted.Digest)
			exported := httpGet(t, origin+"/v1/config-transfer/export", nil)
			var copied struct {
				Profiles []struct {
					Priority []string `json:"priority"`
				} `json:"profiles"`
			}
			if err := json.Unmarshal(exported.body, &copied); err != nil || exported.status != http.StatusOK || len(copied.Profiles) != 1 || len(copied.Profiles[0].Priority) != 128 {
				t.Fatalf("exported priority after apply=%s status=%d err=%v", exported.body, exported.status, err)
			}
		})
	}
}

// TestConfigTransferRoundTripsThroughServe starts the command boundary and
// proves its empty-state export can be previewed and applied to a freshly
// initialized persistent store. The HTTP/application/SQLite tests cover the
// richer fixture; this is the user-visible command lifecycle oracle.
func TestConfigTransferRoundTripsThroughServe(t *testing.T) {
	catalog := filepath.Join("..", "..", "testdata", "expiry", "catalog")
	data := filepath.Join(t.TempDir(), "data")
	origin, cancel, done, stderr := startServeServer(t, catalog, data, runtimeDeps{Now: func() time.Time {
		return time.Date(2026, 9, 4, 12, 0, 0, 0, time.UTC)
	}})
	defer func() {
		cancel()
		if code := <-done; code != 0 {
			t.Fatalf("server code=%d stderr=%s", code, stderr.String())
		}
	}()

	exported := httpGet(t, origin+"/v1/config-transfer/export", nil)
	if exported.status != http.StatusOK {
		t.Fatalf("export status=%d body=%s", exported.status, exported.body)
	}
	previewBody := postJSON(t, origin+"/v1/config-transfer/preview", string(exported.body))
	var preview struct {
		Digest string `json:"digest"`
	}
	if err := json.Unmarshal(previewBody, &preview); err != nil || preview.Digest == "" {
		t.Fatalf("preview=%s err=%v", previewBody, err)
	}
	applyBody := postConfigTransfer(t, origin+"/v1/config-transfer/apply", string(exported.body), preview.Digest)
	var applied struct {
		Applied bool `json:"applied"`
	}
	if err := json.Unmarshal(applyBody, &applied); err != nil || !applied.Applied {
		t.Fatalf("apply=%s err=%v", applyBody, err)
	}
}

func postConfigTransfer(t *testing.T, endpoint, body, digest string) []byte {
	t.Helper()
	request, err := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Routevane-Request", "1")
	request.Header.Set("X-Routevane-Transfer-Digest", digest)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	payload, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		t.Fatalf("POST %s status=%d body=%s", endpoint, response.StatusCode, payload)
	}
	return payload
}
