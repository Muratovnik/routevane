package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// TestProfileEditsReachEveryOutputThroughTheSameSubscription is the end-to-end
// oracle of ADR 0013: one profile feeds several formats, editing its composition
// changes what those formats publish, and the subscription URL issued once at
// output creation keeps resolving to the newest file.
func TestProfileEditsReachEveryOutputThroughTheSameSubscription(t *testing.T) {
	catalog := filepath.Join("..", "..", "testdata", "expiry", "catalog")
	data := filepath.Join(t.TempDir(), "data")
	now := time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC)
	resolver := &hostAddressResolver{}
	resolver.set(map[string][]string{
		"youtube.expiry.test": {"192.0.2.10"},
		"discord.expiry.test": {"198.51.100.20"},
	})
	origin, cancel, done, stderr := startServeServerWithHostResolver(t, catalog, data, resolver, func() time.Time { return now })
	defer func() {
		cancel()
		if code := <-done; code != 0 {
			t.Fatalf("server code=%d stderr=%s", code, stderr.String())
		}
	}()

	profileID, routerOutput, subscriptionURL := createProfileOutput(t, origin, "Видео", "keenetic", "youtube")
	singboxOutput := addOutput(t, origin, profileID, "singbox")

	first := refreshAndBuild(t, origin, profileID, routerOutput)
	firstFile := httpGet(t, subscriptionURL, nil)
	if firstFile.status != http.StatusOK || !strings.Contains(string(firstFile.body), "192.0.2.10") {
		t.Fatalf("first publication=%d %s", firstFile.status, firstFile.body)
	}
	if strings.Contains(string(firstFile.body), "198.51.100.20") {
		t.Fatalf("a list outside the profile reached the file: %s", firstFile.body)
	}

	// Editing the profile is what a rebuild then publishes: the output row, its
	// subscription and its identity are untouched by the edit.
	updated := postJSON(t, origin+"/v1/profiles/"+profileID+"/update", `{"name":"Видео и общение","lists":["youtube","discord"]}`)
	var updateResponse struct {
		Profile struct {
			ID    string   `json:"id"`
			Name  string   `json:"name"`
			Lists []string `json:"lists"`
		} `json:"profile"`
	}
	if err := json.Unmarshal(updated, &updateResponse); err != nil {
		t.Fatal(err)
	}
	if updateResponse.Profile.ID != profileID || updateResponse.Profile.Name != "Видео и общение" || len(updateResponse.Profile.Lists) != 2 {
		t.Fatalf("update response=%s", updated)
	}

	second := refreshAndBuild(t, origin, profileID, routerOutput)
	if second.Artifact.ID == first.Artifact.ID {
		t.Fatal("an edited profile republished the same artifact")
	}
	secondFile := httpGet(t, subscriptionURL, nil)
	if secondFile.status != http.StatusOK {
		t.Fatalf("second publication status=%d", secondFile.status)
	}
	for _, address := range []string{"192.0.2.10", "198.51.100.20"} {
		if !strings.Contains(string(secondFile.body), address) {
			t.Fatalf("the edited composition is missing %s: %s", address, secondFile.body)
		}
	}

	// The second output serves the same profile in its own format. It is
	// domain-capable, so it carries the names rather than the addresses the
	// router dialect had to fall back to.
	singboxBuild := refreshAndBuild(t, origin, profileID, singboxOutput)
	singboxFile := httpGet(t, origin+"/v1/artifacts/"+singboxBuild.Artifact.ID, nil)
	if singboxFile.status != http.StatusOK {
		t.Fatalf("second format status=%d body=%s", singboxFile.status, singboxFile.body)
	}
	for _, domain := range []string{"youtube.com", "discord.com"} {
		if !strings.Contains(string(singboxFile.body), domain) {
			t.Fatalf("the second format is missing %s: %s", domain, singboxFile.body)
		}
	}
	if string(singboxFile.body) == string(secondFile.body) {
		t.Fatal("two formats produced identical bytes")
	}

	// One output per format: asking again returns the existing one instead of
	// issuing a second subscription for the same file.
	duplicate := postGuardedBody(t, origin+"/v1/profiles/"+profileID+"/outputs", `{"target_id":"keenetic"}`)
	if duplicate.status != http.StatusConflict {
		t.Fatalf("duplicate output status=%d body=%s", duplicate.status, duplicate.body)
	}

	// The library states the profile, its composition and both of its outputs.
	library := httpGet(t, origin+"/v1/profiles", nil)
	var listing struct {
		Profiles []struct {
			ID      string   `json:"id"`
			Name    string   `json:"name"`
			Lists   []string `json:"lists"`
			Outputs []struct {
				ID       string `json:"id"`
				TargetID string `json:"target_id"`
				Latest   *struct {
					ID string `json:"id"`
				} `json:"latest"`
			} `json:"outputs"`
		} `json:"profiles"`
	}
	if err := json.Unmarshal(library.body, &listing); err != nil {
		t.Fatal(err)
	}
	if len(listing.Profiles) != 1 || listing.Profiles[0].Name != "Видео и общение" || len(listing.Profiles[0].Lists) != 2 || len(listing.Profiles[0].Outputs) != 2 {
		t.Fatalf("library=%s", library.body)
	}
	for _, output := range listing.Profiles[0].Outputs {
		if output.Latest == nil {
			t.Fatalf("output %s (%s) reports no published file", output.ID, output.TargetID)
		}
	}
	if strings.Contains(string(library.body), "rv1.") {
		t.Fatalf("the library repeats a subscription secret: %s", library.body)
	}
}

// The editor sends the stored fields on a rename, including a dormant member
// that may come back to this category later.
func TestProfileRenamePreservesLiveCategoryPreferences(t *testing.T) {
	catalog := writeAlphaBetaCatalog(t)
	data := filepath.Join(t.TempDir(), "data")
	start := func() (string, func()) {
		t.Helper()
		origin, cancel, done, stderr := startAlphaBetaServeServer(t, catalog, data, time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC))
		return origin, func() {
			cancel()
			if code := <-done; code != 0 {
				t.Errorf("server exited %d: %s", code, stderr.String())
			}
		}
	}
	var category struct{ Category struct{ ID string } }
	var saved struct{ Profile struct{ ID string } }
	func() {
		origin, stop := start()
		defer stop()
		raw := postJSON(t, origin+"/v1/categories", `{"title":"Games","lists":["alpha","beta"]}`)
		if err := json.Unmarshal(raw, &category); err != nil || category.Category.ID == "" {
			t.Fatalf("category=%s err=%v", raw, err)
		}
		create := `{"name":"Games","categories":["` + category.Category.ID + `"],"priority":["beta","alpha"],"list_domains":{"beta":["old.example"]}}`
		raw = postJSON(t, origin+"/v1/profiles", create)
		if err := json.Unmarshal(raw, &saved); err != nil || saved.Profile.ID == "" {
			t.Fatalf("profile=%s err=%v", raw, err)
		}
		profileURL := origin + "/v1/profiles/" + saved.Profile.ID
		postJSON(t, origin+"/v1/categories/"+category.Category.ID+"/update", `{"lists":["alpha"]}`)
		postJSON(t, profileURL+"/refresh", "{}")
		preview := origin + "/v1/profiles/preview"
		request := func(id string) string { return strings.Replace(create, `"name":"Games"`, `"profile_id":"`+id+`"`, 1) }
		for _, badID := range []string{"malformed", strings.Repeat("0", 32)} {
			if r := postGuardedBody(t, preview, request(badID)); r.status != http.StatusNotFound {
				t.Fatalf("unknown profile forecast status=%d", r.status)
			}
		}
		forecast := postJSON(t, preview, request(saved.Profile.ID))
		if !strings.Contains(string(forecast), `"fits":true`) {
			t.Fatalf("forecast=%s", forecast)
		}
		forged := strings.Replace(request(saved.Profile.ID), "old.example", "changed.example", 1)
		if r := postGuardedBody(t, preview, forged); r.status != http.StatusUnprocessableEntity {
			t.Fatalf("unsaved dormant override accepted: %d", r.status)
		}
		if refused := postGuardedBody(t, origin+"/v1/profiles", create); refused.status != http.StatusUnprocessableEntity {
			t.Fatalf("new profile accepted dormant preferences: %d", refused.status)
		}
		postJSON(t, profileURL+"/update", strings.Replace(create, `"Games"`, `"Partial"`, 1))
		postJSON(t, origin+"/v1/categories/"+category.Category.ID+"/update", `{"lists":[]}`)
		empty := `{"name":"Empty","categories":["` + category.Category.ID + `"]}`
		if refused := postGuardedBody(t, origin+"/v1/profiles", empty); refused.status != http.StatusUnprocessableEntity {
			t.Fatalf("new empty profile status=%d", refused.status)
		}
		postJSON(t, profileURL+"/update", strings.Replace(create, `"Games"`, `"Renamed"`, 1))
	}()
	origin, stop := start()
	defer stop()
	postJSON(t, origin+"/v1/categories/"+category.Category.ID+"/update", `{"lists":["alpha","beta"]}`)
	detail := httpGet(t, origin+"/v1/profiles/"+saved.Profile.ID, nil)
	var got struct {
		Profile struct {
			Name        string
			ListDomains map[string][]string `json:"list_domains"`
		}
		Resolved []string
	}
	if err := json.Unmarshal(detail.body, &got); err != nil || got.Profile.Name != "Renamed" || strings.Join(got.Resolved, ",") != "beta,alpha" || strings.Join(got.Profile.ListDomains["beta"], ",") != "old.example" {
		t.Fatalf("restored profile=%s err=%v", detail.body, err)
	}
}

// Eight lists of 64 maximum-length domains fill the profile's allowance.
// A single list needs 16,385 bytes in SQLite and the whole draft exceeds
// 128 KiB on the wire, including when the editor echoes a stored profile.
func TestProfileFullDomainOverridesSurviveEditsAndTransfer(t *testing.T) {
	catalog := writeAlphaBetaCatalog(t)
	start := func() string {
		t.Helper()
		origin, cancel, done, stderr := startAlphaBetaServeServer(t, catalog, filepath.Join(t.TempDir(), "data"), time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC))
		t.Cleanup(func() {
			cancel()
			if code := <-done; code != 0 {
				t.Errorf("server exited %d: %s", code, stderr.String())
			}
		})
		return origin
	}
	origin := start()
	lists := make([]string, 8)
	overrides := make(map[string][]string)
	for i := range lists {
		var item struct{ List struct{ ID string } }
		raw := postJSON(t, origin+"/v1/lists", fmt.Sprintf(`{"title":"Test %d","domains":["192.0.2.%d"]}`, i, i+1))
		if err := json.Unmarshal(raw, &item); err != nil || item.List.ID == "" {
			t.Fatalf("list=%s err=%v", raw, err)
		}
		lists[i] = item.List.ID
		domains := make([]string, 64)
		for j := range domains {
			domains[j] = fmt.Sprintf("%02d%02d", i, j) + strings.Repeat("a", 59) + "." + strings.Repeat("b", 63) + "." + strings.Repeat("c", 63) + "." + strings.Repeat("d", 61)
		}
		if row, err := json.Marshal(domains); err != nil || len(row) != 16385 {
			t.Fatalf("override row bytes=%d err=%v", len(row), err)
		}
		overrides[item.List.ID] = domains
	}
	slices.Sort(lists)
	fields, err := json.Marshal(map[string]any{"lists": lists, "priority": lists, "list_domains": overrides})
	if err != nil || len(fields) <= 128<<10 {
		t.Fatalf("draft bytes=%d err=%v", len(fields), err)
	}
	profiles := origin + "/v1/profiles"
	postJSON(t, profiles+"/preview", string(fields))
	base := string(fields[:len(fields)-1])
	var saved struct{ Profile struct{ ID string } }
	raw := postJSON(t, profiles, base+`,"name":"Original"}`)
	if err := json.Unmarshal(raw, &saved); err != nil || saved.Profile.ID == "" {
		t.Fatalf("create profile err=%v", err)
	}
	postJSON(t, profiles+"/preview", base+`,"profile_id":"`+saved.Profile.ID+`"}`)
	postJSON(t, profiles+"/"+saved.Profile.ID+"/update", base+`,"name":"Renamed"}`)

	export := func(server string) string {
		t.Helper()
		response := httpGet(t, server+"/v1/config-transfer/export", nil)
		var doc struct {
			Version  string
			Profiles []struct {
				Name        string
				Priority    []string
				ListDomains map[string][]string `json:"list_domains"`
			}
		}
		if err := json.Unmarshal(response.body, &doc); err != nil || response.status != http.StatusOK || len(doc.Profiles) != 1 {
			t.Fatalf("export status=%d profiles=%d err=%v", response.status, len(doc.Profiles), err)
		}
		if doc.Version != "config-transfer-v1.5" {
			t.Fatalf("a reader with the 16,384-byte cap could accept %q", doc.Version)
		}
		p := doc.Profiles[0]
		if p.Name != "Renamed" || len(p.Priority) != len(lists) || len(p.ListDomains) != len(lists) {
			t.Fatalf("name=%q priority=%d overrides=%d", p.Name, len(p.Priority), len(p.ListDomains))
		}
		// The portable refs need not match the original IDs.
		for i, ref := range p.Priority {
			if !slices.Equal(p.ListDomains[ref], overrides[lists[i]]) {
				t.Fatalf("overrides changed for list at position %d", i)
			}
		}
		return string(response.body)
	}
	payload := export(origin)
	target := start()
	var preview struct{ Digest string }
	raw = postJSON(t, target+"/v1/config-transfer/preview", payload)
	if err := json.Unmarshal(raw, &preview); err != nil || preview.Digest == "" {
		t.Fatalf("transfer preview err=%v", err)
	}
	postConfigTransfer(t, target+"/v1/config-transfer/apply", payload, preview.Digest)
	export(target)
}

// SQLite stores 128 priority positions. A live category can grow after a
// profile was created, without claiming another stored position.
func TestProfilePriorityLimitSeparatesNewDraftsFromLiveMembership(t *testing.T) {
	origin, cancel, done, stderr := startAlphaBetaServeServer(t, writeAlphaBetaCatalog(t), filepath.Join(t.TempDir(), "data"), time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC))
	defer func() {
		cancel()
		if code := <-done; code != 0 {
			t.Errorf("server exited %d: %s", code, stderr.String())
		}
	}()
	var direct []string
	for i := 1; i <= 127; i++ {
		var item struct{ List struct{ ID string } }
		raw := postJSON(t, origin+"/v1/lists", fmt.Sprintf(`{"title":"Test %d","domains":["192.0.2.%d"]}`, i, i))
		if err := json.Unmarshal(raw, &item); err != nil || item.List.ID == "" {
			t.Fatalf("list=%s err=%v", raw, err)
		}
		direct = append(direct, item.List.ID)
	}
	var category struct{ Category struct{ ID string } }
	raw := postJSON(t, origin+"/v1/categories", `{"title":"Live","lists":["alpha"]}`)
	if err := json.Unmarshal(raw, &category); err != nil || category.Category.ID == "" {
		t.Fatalf("category=%s err=%v", raw, err)
	}
	profiles := origin + "/v1/profiles"
	// The profile stores direct selections in canonical order.
	slices.Sort(direct)
	lists, err := json.Marshal(direct)
	if err != nil {
		t.Fatal(err)
	}
	selection := `{"lists":` + string(lists) + `,"categories":["` + category.Category.ID + `"]`
	var saved struct {
		Profile struct {
			ID       string
			Priority []string
		}
	}
	raw = postJSON(t, profiles, selection+`,"name":"Full"}`)
	if err := json.Unmarshal(raw, &saved); err != nil || len(saved.Profile.Priority) != 128 {
		t.Fatalf("created %d positions, err=%v", len(saved.Profile.Priority), err)
	}
	profile := profiles + "/" + saved.Profile.ID
	priority, err := json.Marshal(saved.Profile.Priority)
	if err != nil {
		t.Fatal(err)
	}
	stored := selection + `,"priority":` + string(priority)
	postJSON(t, origin+"/v1/categories/"+category.Category.ID+"/update", `{"lists":["alpha","beta"]}`)
	postJSON(t, profile+"/refresh", "{}")
	echo := stored + `,"profile_id":"` + saved.Profile.ID + `"`
	if forecast := postJSON(t, profiles+"/preview", echo+"}"); !strings.Contains(string(forecast), `"fits":true`) {
		t.Fatalf("live preview=%s", forecast)
	}
	postJSON(t, profile+"/update", stored+`,"name":"Renamed"}`)

	// A new draft or a real edit would instead have to persist all 129.
	allDirect, err := json.Marshal(append(direct, "alpha", "beta"))
	if err != nil {
		t.Fatal(err)
	}
	for _, action := range []struct{ path, body string }{
		{profiles + "/preview", `{"lists":` + string(allDirect) + "}"},
		{profiles + "/preview", selection + "}"},
		{profiles, selection + `,"name":"Too many"}`},
		{profiles + "/preview", echo + `,"list_domains":{"alpha":[]}}`},
		{profile + "/update", stored + `,"name":"Edited","list_domains":{"alpha":[]}}`},
	} {
		r := postGuardedBody(t, action.path, action.body)
		var refusal struct {
			Code      string
			Projected int `json:"projected_lists"`
			Maximum   int `json:"maximum_lists"`
		}
		if err := json.Unmarshal(r.body, &refusal); err != nil || r.status != http.StatusUnprocessableEntity || refusal.Code != "profile_priority_limit" || refusal.Projected != 129 || refusal.Maximum != 128 {
			t.Fatalf("%s status=%d refusal=%+v err=%v", action.path, r.status, refusal, err)
		}
	}
	detail := httpGet(t, profile, nil)
	var got struct {
		Profile struct {
			Name     string
			Priority []string
		}
		Resolved []string
	}
	if err := json.Unmarshal(detail.body, &got); err != nil || got.Profile.Name != "Renamed" || len(got.Resolved) != 129 || !slices.Equal(got.Profile.Priority, saved.Profile.Priority) {
		t.Fatalf("profile after refusals=%s err=%v", detail.body, err)
	}
}
