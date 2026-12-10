package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
)

// This is the public send path: published output, confirmed HTTP attempt,
// durable SQLite ownership and the device's own group/route read-back.
func TestFQDNSendKeepsClaudeGroupAcrossEditsArchiveAndServerRestart(t *testing.T) {
	catalog := writeAlphaBetaCatalog(t)
	target, err := os.ReadFile(filepath.Join("..", "..", "catalog", "targets", "keenetic-dns.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(catalog, "targets", "keenetic-dns.yaml"), target, 0o600); err != nil {
		t.Fatal(err)
	}
	device := newFQDNE2EDevice()
	device.groups["manual"] = fqdnE2EGroup{Description: "Operator list", Entries: []string{"manual.example"}}
	deviceServer := httptest.NewServer(device.handler())
	defer deviceServer.Close()
	data := filepath.Join(t.TempDir(), "data")
	deps := runtimeDeps{DeviceDialer: redirectDialer{target: deviceServer.Listener.Addr().String()}}
	origin, stop, done, stderr := startServeServer(t, catalog, data, deps)
	defer func() {
		if stop != nil {
			stop()
			if code := <-done; code != 0 {
				t.Errorf("serve=%d stderr=%s", code, stderr.String())
			}
		}
	}()
	created := postJSON(t, origin+"/v1/lists", `{"title":"Claude","domains":["claude.ai"]}`)
	var list struct {
		List struct{ ID string } `json:"list"`
	}
	if err := json.Unmarshal(created, &list); err != nil || list.List.ID == "" {
		t.Fatalf("create Claude=%s err=%v", created, err)
	}
	profileID, outputID, _ := createProfileOutput(t, origin, "Home AI", "keenetic-dns", list.List.ID)
	artifactID := refreshAndBuild(t, origin, profileID, outputID).Artifact.ID
	send := func(attempt string, confirm bool) {
		t.Helper()
		body, err := json.Marshal(map[string]any{
			"attempt_id": attempt, "confirm": confirm, "device": "http://10.255.0.1",
			"username": deviceUser, "password": devicePassword, "interface": deviceInterfaceName,
		})
		if err != nil {
			t.Fatal(err)
		}
		response := postGuardedBody(t, origin+"/v1/artifacts/"+artifactID+"/deploy", string(body))
		if response.status != http.StatusOK || confirm && (!strings.Contains(string(response.body), `"status":"succeeded"`) || !strings.Contains(string(response.body), `"applied":true`)) {
			t.Fatalf("send status=%d body=%s", response.status, response.body)
		}
	}
	assertBinding := func() {
		t.Helper()
		response := postGuardedBody(t, origin+"/v1/profiles/"+profileID+"/outputs", `{"target_id":"keenetic-dns"}`)
		var bound struct {
			Output struct{ ID string } `json:"output"`
		}
		if err := json.Unmarshal(response.body, &bound); err != nil || response.status != http.StatusConflict || bound.Output.ID != outputID {
			t.Fatalf("repeat format selection changed identity: %d %s err=%v", response.status, response.body, err)
		}
	}
	groupName := ""
	assertClaude := func(want ...string) {
		t.Helper()
		groups, routes, _ := device.snapshot()
		if len(groups) != 2 || len(routes) != 1 || !reflect.DeepEqual(groups["manual"], fqdnE2EGroup{Description: "Operator list", Entries: []string{"manual.example"}}) {
			t.Fatalf("duplicate groups or foreign changes: groups=%#v routes=%v", groups, routes)
		}
		for name, group := range groups {
			if name == "manual" {
				continue
			}
			if groupName == "" {
				groupName = name
			}
			if name != groupName || group.Description != "Claude" || !reflect.DeepEqual(group.Entries, want) || routes[name] != deviceInterfaceName {
				t.Fatalf("Claude changed identity, title or contents: %s %#v route=%s", name, group, routes[name])
			}
		}
	}
	send("", false)
	if _, _, commands := device.snapshot(); commands != 0 {
		t.Fatal("preview wrote to the device")
	}
	send(strings.Repeat("1", 32), true)
	assertClaude("claude.ai")
	assertBinding()
	_, _, firstCommands := device.snapshot()
	send(strings.Repeat("2", 32), true)
	assertClaude("claude.ai")
	if _, _, commands := device.snapshot(); commands != firstCommands {
		t.Fatal("repeat send submitted mutations for an unchanged group")
	}
	postJSON(t, origin+"/v1/lists/"+list.List.ID+"/update", `{"title":"Claude","domains":["anthropic.com","claude.ai"]}`)
	artifactID = refreshAndBuild(t, origin, profileID, outputID).Artifact.ID
	send(strings.Repeat("3", 32), true)
	assertClaude("anthropic.com", "claude.ai")
	_, _, changedCommands := device.snapshot()
	postJSON(t, origin+"/v1/profiles/"+profileID+"/archive", `{}`)
	postJSON(t, origin+"/v1/profiles/"+profileID+"/restore", `{}`)
	assertBinding()
	stop()
	code := <-done
	stop = nil
	if code != 0 {
		t.Fatalf("first serve=%d stderr=%s", code, stderr.String())
	}
	origin, stop, done, stderr = startServeServer(t, catalog, data, deps)
	assertBinding()
	// A new user action after restart is not an attempt replay. It must read
	// the persisted ownership and find the already complete object in place.
	send(strings.Repeat("4", 32), true)
	assertClaude("anthropic.com", "claude.ai")
	if _, _, commands := device.snapshot(); commands != changedCommands {
		t.Fatal("archive/restore or process restart created new device effects")
	}
}

type fqdnE2EGroup struct {
	Description string
	Entries     []string
}

// The FQDN device double shares the authenticated router identity with the
// static-route E2E fixture, and implements the native group command surface.
type fqdnE2EDevice struct {
	base     *fakeKeeneticDevice
	mu       sync.Mutex
	groups   map[string]fqdnE2EGroup
	routes   map[string]string
	reject   map[string]bool
	commands int
	// keepDeletedGroups acknowledges a group deletion without performing it,
	// so a read-back finds the group still there.
	keepDeletedGroups bool
}

func newFQDNE2EDevice() *fqdnE2EDevice {
	return &fqdnE2EDevice{base: newFakeKeeneticDevice(), groups: map[string]fqdnE2EGroup{}, routes: map[string]string{}, reject: map[string]bool{}}
}

func (d *fqdnE2EDevice) snapshot() (map[string]fqdnE2EGroup, map[string]string, int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	groups := maps.Clone(d.groups)
	for name, group := range groups {
		group.Entries = slices.Clone(group.Entries)
		slices.Sort(group.Entries)
		groups[name] = group
	}
	return groups, maps.Clone(d.routes), d.commands
}

func (d *fqdnE2EDevice) handler() http.Handler {
	base := d.base.handler()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		d.base.mu.Lock()
		authenticated := d.base.authenticated
		d.base.mu.Unlock()
		if !authenticated || r.URL.Path != "/rci/object-group/fqdn" && r.URL.Path != "/rci/dns-proxy/route" && r.URL.Path != "/rci/" && r.URL.Path != "/ci/startup-config" {
			base.ServeHTTP(w, r)
			return
		}
		d.mu.Lock()
		defer d.mu.Unlock()
		switch r.URL.Path {
		case "/rci/object-group/fqdn":
			groups := map[string]any{}
			for name, group := range d.groups {
				entries := make([]map[string]string, 0, len(group.Entries))
				for _, value := range group.Entries {
					entries = append(entries, map[string]string{"address": value})
				}
				groups[name] = map[string]any{"include": entries, "description": group.Description}
			}
			writeDeviceJSON(w, groups)
		case "/rci/dns-proxy/route":
			routes := make([]map[string]any, 0, len(d.routes))
			for name, attached := range d.routes {
				routes = append(routes, map[string]any{"group": name, "interface": attached, "auto": true, "reject": d.reject[name]})
			}
			writeDeviceJSON(w, routes)
		case "/ci/startup-config":
			var config struct {
				Groups map[string]fqdnE2EGroup
				Routes map[string]string
				Reject map[string]bool
			}
			if r.Method == http.MethodGet {
				config.Groups, config.Routes, config.Reject = d.groups, d.routes, d.reject
				writeDeviceJSON(w, config)
			} else if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&config); err != nil {
				w.WriteHeader(http.StatusBadRequest)
			} else {
				d.groups, d.routes, d.reject = config.Groups, config.Routes, config.Reject
				w.WriteHeader(http.StatusOK)
			}
		case "/rci/":
			var commands []struct{ Parse string }
			if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&commands); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			answers := make([]map[string]any, 0, len(commands))
			for _, command := range commands {
				d.commands++
				status := "message"
				if !d.applyCommand(command.Parse) {
					status = "error"
				}
				answers = append(answers, map[string]any{"parse": map[string]any{"status": []map[string]string{{"status": status, "code": "parsed"}}}})
			}
			writeDeviceJSON(w, answers)
		}
	})
}

func (d *fqdnE2EDevice) applyCommand(line string) bool {
	if line == "system configuration save" {
		return true
	}
	remove := strings.HasPrefix(line, "no ")
	line = strings.TrimPrefix(line, "no ")
	parts := strings.SplitN(line, " ", 5)
	if len(parts) >= 3 && parts[0] == "object-group" && parts[1] == "fqdn" {
		name := parts[2]
		group, exists := d.groups[name]
		if len(parts) == 3 {
			if remove {
				if d.routes[name] != "" {
					return false
				}
				if !d.keepDeletedGroups {
					delete(d.groups, name)
				}
			} else if !exists {
				d.groups[name] = fqdnE2EGroup{}
			}
			return true
		}
		if len(parts) != 5 || !exists {
			return false
		}
		switch parts[3] {
		case "include":
			if remove {
				group.Entries = slices.DeleteFunc(group.Entries, func(value string) bool { return value == parts[4] })
			} else if !slices.Contains(group.Entries, parts[4]) {
				group.Entries = append(group.Entries, parts[4])
			}
		case "description":
			value := parts[4]
			if remove || len(value) < 2 || value[0] != '"' || value[len(value)-1] != '"' || strings.ContainsAny(value[1:len(value)-1], "\"\\\r\n") {
				return false
			}
			group.Description = value[1 : len(value)-1]
		default:
			return false
		}
		d.groups[name] = group
		return true
	}
	fields := strings.Fields(line)
	if len(fields) >= 5 && fields[0] == "dns-proxy" && fields[1] == "route" && fields[2] == "object-group" {
		if remove && len(fields) == 5 {
			delete(d.routes, fields[3])
			delete(d.reject, fields[3])
			return true
		}
		if _, exists := d.groups[fields[3]]; exists && (len(fields) == 6 || len(fields) == 7 && fields[6] == "reject") && fields[5] == "auto" {
			d.routes[fields[3]] = fields[4]
			d.reject[fields[3]] = len(fields) == 7
			return true
		}
	}
	return false
}

func TestKeeneticComparisonAndPerListReject(t *testing.T) {
	catalog := writeAlphaBetaCatalog(t)
	target, err := os.ReadFile(filepath.Join("..", "..", "catalog", "targets", "keenetic-dns.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(catalog, "targets", "keenetic-dns.yaml"), target, 0600); err != nil {
		t.Fatal(err)
	}
	d := newFQDNE2EDevice()
	d.groups["partial"] = fqdnE2EGroup{Description: "Handmade", Entries: []string{"a.claude.ai", "other.example"}}
	d.groups["full"] = fqdnE2EGroup{Entries: []string{"claude.ai"}}
	d.routes["partial"], d.routes["full"] = deviceInterfaceName, deviceInterfaceName
	server := httptest.NewServer(d.handler())
	defer server.Close()
	origin, stop, done, stderr := startServeServer(t, catalog, filepath.Join(t.TempDir(), "data"), runtimeDeps{DeviceDialer: redirectDialer{target: server.Listener.Addr().String()}})
	defer func() {
		stop()
		if code := <-done; code != 0 {
			t.Errorf("serve=%d %s", code, stderr.String())
		}
	}()
	var made struct{ List struct{ ID string } }
	if err := json.Unmarshal(postJSON(t, origin+"/v1/lists", `{"title":"Claude","domains":["claude.ai"]}`), &made); err != nil {
		t.Fatal(err)
	}
	profile, out, _ := createProfileOutput(t, origin, "AI", "keenetic-dns", made.List.ID)
	artifact := refreshAndBuild(t, origin, profile, out).Artifact.ID
	url := origin + "/v1/artifacts/" + artifact + "/deploy"
	send := func(options map[string]any) httpResponse {
		t.Helper()
		options["device"], options["username"], options["password"], options["interface"] = "http://10.255.0.1", deviceUser, devicePassword, deviceInterfaceName
		raw, err := json.Marshal(options)
		if err != nil {
			t.Fatal(err)
		}
		return postGuardedBody(t, url, string(raw))
	}
	compare := func(onRouter, partial, full int) {
		t.Helper()
		_, _, before := d.snapshot()
		r := send(map[string]any{"compare": true})
		var result struct {
			Plan struct {
				Comparison struct {
					Groups []struct {
						Name      string
						OnRouter  int      `json:"on_router"`
						AfterSend int      `json:"after_send"`
						Uncovered []string `json:"uncovered_after_send"`
					}
				}
			}
		}
		if err := json.Unmarshal(r.body, &result); err != nil || r.status != 200 {
			t.Fatalf("compare: %d %s", r.status, r.body)
		}
		g := result.Plan.Comparison.Groups
		if len(g) != 2 || g[0].Name != "full" || g[0].OnRouter != onRouter || g[0].AfterSend != full || len(g[0].Uncovered) != 0 || g[1].Name != "partial" || g[1].OnRouter != onRouter || g[1].AfterSend != partial || !slices.Equal(g[1].Uncovered, []string{"other.example"}) {
			t.Fatalf("comparison: %s", r.body)
		}
		if _, _, after := d.snapshot(); after != before {
			t.Fatalf("comparison submitted commands: %d → %d", before, after)
		}
	}
	set := func(enabled bool) {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"list_id": made.List.ID, "reject": enabled})
		if r := putGuardedBody(t, origin+"/v1/outputs/"+out+"/fqdn-reject", string(b)); r.status != 200 {
			t.Fatalf("policy: %s", r.body)
		}
	}
	apply := func(id string) {
		t.Helper()
		r := send(map[string]any{"confirm": true, "attempt_id": strings.Repeat(id, 32)})
		if r.status != 200 || !strings.Contains(string(r.body), `"applied":true`) {
			t.Fatalf("send: %d %s", r.status, r.body)
		}
	}
	compare(0, 1, 1)
	set(true)
	apply("1")
	var owned string
	groups, _, _ := d.snapshot()
	for name := range groups {
		if name != "full" && name != "partial" {
			owned = name
		}
	}
	d.mu.Lock()
	active := d.reject[owned]
	d.mu.Unlock()
	if owned == "" || !active {
		t.Fatalf("reject missing: %s", owned)
	}
	compare(1, 1, 1)
	d.mu.Lock()
	d.routes[owned] = "Wireguard1"
	d.mu.Unlock()
	compare(0, 1, 1)
	set(false)
	apply("2")
	d.mu.Lock()
	active = d.reject[owned]
	d.reject[owned] = true
	d.mu.Unlock()
	if active {
		t.Fatal("reject survived disabling")
	}
	_, _, before := d.snapshot()
	r := send(map[string]any{"confirm": true, "attempt_id": strings.Repeat("3", 32)})
	if r.status != http.StatusConflict || !strings.Contains(string(r.body), "fqdn_ownership_conflict") {
		t.Fatalf("foreign reject: %d %s", r.status, r.body)
	}
	if _, _, after := d.snapshot(); after != before {
		t.Fatal("ownership refusal submitted a mutation")
	}
}

func TestImportManualFQDNGroupAtomicallyAndCompareAfterSending(t *testing.T) {
	catalog := writeAlphaBetaCatalog(t)
	target, err := os.ReadFile(filepath.Join("..", "..", "catalog", "targets", "keenetic-dns.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(catalog, "targets", "keenetic-dns.yaml"), target, 0600); err != nil {
		t.Fatal(err)
	}
	data := t.TempDir()
	d := newFQDNE2EDevice()
	const name = "manual-vpn"
	entries := make([]string, 300)
	for i := range entries {
		entries[i] = fmt.Sprintf("name-%03d.example.org", i)
	}
	d.groups[name] = fqdnE2EGroup{Description: "Migration", Entries: entries}
	d.routes[name] = deviceInterfaceName
	d.reject[name] = true
	router := httptest.NewServer(d.handler())
	defer router.Close()
	origin, stop, done, stderr := startServeServer(t, catalog, data, runtimeDeps{DeviceDialer: redirectDialer{target: router.Listener.Addr().String()}})
	defer func() {
		stop()
		if code := <-done; code != 0 {
			t.Errorf("serve=%d %s", code, stderr.String())
		}
	}()
	var base struct{ List struct{ ID string } }
	if err := json.Unmarshal(postJSON(t, origin+"/v1/lists", `{"title":"Initial","domains":["other.example.org"]}`), &base); err != nil {
		t.Fatal(err)
	}
	profile, out, _ := createProfileOutput(t, origin, "VPN", "keenetic-dns", base.List.ID)
	first := refreshAndBuild(t, origin, profile, out).Artifact.ID
	remote := func(artifact string, options map[string]any) httpResponse {
		t.Helper()
		options["device"], options["username"], options["password"], options["interface"] = "http://10.255.0.1", deviceUser, devicePassword, deviceInterfaceName
		raw, _ := json.Marshal(options)
		return postGuardedBody(t, origin+"/v1/artifacts/"+artifact+"/deploy", string(raw))
	}
	read := func(id string, onRouter, afterSend int) (group struct {
		Entries            []string
		Name, Description  string
		Reject, Auto       bool
		OnRouter           int      `json:"on_router"`
		AfterSend          int      `json:"after_send"`
		UncoveredOnRouter  []string `json:"uncovered_on_router"`
		UncoveredAfterSend []string `json:"uncovered_after_send"`
	}) {
		t.Helper()
		reply := remote(id, map[string]any{"compare": true})
		var payload struct {
			Plan struct {
				Comparison struct{ Groups []json.RawMessage }
			}
		}
		if err := json.Unmarshal(reply.body, &payload); err != nil || len(payload.Plan.Comparison.Groups) != 1 {
			t.Fatalf("comparison: %s", reply.body)
		}
		if err := json.Unmarshal(payload.Plan.Comparison.Groups[0], &group); err != nil || group.Name != name || !group.Auto || !group.Reject || !slices.Equal(group.Entries, entries) {
			t.Fatalf("unexpected group: %s", payload.Plan.Comparison.Groups[0])
		}
		if group.OnRouter != onRouter || group.AfterSend != afterSend {
			t.Fatalf("reject coverage on router/after send: got %d/%d, want %d/%d", group.OnRouter, group.AfterSend, onRouter, afterSend)
		}
		if !slices.Equal(group.UncoveredOnRouter, entries[onRouter:]) || !slices.Equal(group.UncoveredAfterSend, entries[afterSend:]) {
			t.Fatal("uncovered entries do not identify the missing tunnel protection")
		}
		return group
	}
	g := read(first, 0, 0)
	req := map[string]any{"request_id": strings.Repeat("c", 32), "title": g.Description, "entries": g.Entries, "reject": g.Reject}
	importGroup := func() httpResponse {
		raw, _ := json.Marshal(req)
		return postGuardedBody(t, origin+"/v1/outputs/"+out+"/import-fqdn-group", string(raw))
	}
	db, err := sql.Open("sqlite", filepath.Join(data, "routevane.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx := context.Background()
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER refuse_import BEFORE UPDATE OF fqdn_reject_lists ON outputs BEGIN SELECT RAISE(ABORT,'test failure at last write'); END`); err != nil {
		t.Fatal(err)
	}
	if result := importGroup(); result.status < 400 {
		t.Fatalf("forced failure accepted %s", result.body)
	}
	var n int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM custom_lists WHERE title='Migration'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("partial list: %d %v", n, err)
	}
	if _, err := db.ExecContext(ctx, `DROP TRIGGER refuse_import`); err != nil {
		t.Fatal(err)
	}
	r := importGroup()
	var created struct {
		List struct {
			ID      string
			Domains []string
		}
	}
	if err := json.Unmarshal(r.body, &created); err != nil || r.status != 201 || !slices.Equal(created.List.Domains, entries) {
		t.Fatalf("import: %d %s", r.status, r.body)
	}
	if retry := importGroup(); retry.status != 201 || string(retry.body) != string(r.body) {
		t.Fatalf("retry: %s", retry.body)
	}
	req["reject"] = false
	if conflict := importGroup(); conflict.status != 409 {
		t.Fatalf("conflicting retry: %s", conflict.body)
	}
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM profile_lists WHERE profile_id=? AND list_id=?`, profile, created.List.ID).Scan(&n); err != nil || n != 1 {
		t.Fatalf("membership: %d %v", n, err)
	}
	if _, _, writes := d.snapshot(); writes != 0 {
		t.Fatalf("the import changed the device: %d", writes)
	}
	current := refreshAndBuild(t, origin, profile, out).Artifact.ID
	if r := remote(first, map[string]any{"compare": true}); r.status == 200 {
		t.Fatal("old comparison accepted")
	}
	send := func(artifact, attempt string) {
		t.Helper()
		result := remote(artifact, map[string]any{"confirm": true, "attempt_id": strings.Repeat(attempt, 32)})
		if result.status != 200 || !strings.Contains(string(result.body), `"applied":true`) {
			t.Fatalf("send: %d %s", result.status, result.body)
		}
	}
	send(current, "e")
	read(current, 300, 300)
	checkProtection := func(want int) {
		t.Helper()
		d.mu.Lock()
		defer d.mu.Unlock()
		var protected int
		for group, g := range d.groups {
			if group != name && d.reject[group] {
				protected += len(g.Entries)
			}
		}
		if protected != want || !slices.Equal(d.groups[name].Entries, entries) || !d.reject[name] {
			t.Fatalf("protected %d, manual group %d", protected, len(d.groups[name].Entries))
		}
	}
	checkProtection(300)

	// An equal entry claimed by the higher list loses protection individually.
	postJSON(t, origin+"/v1/lists/"+base.List.ID+"/update", `{"title":"Initial","domains":["name-299.example.org"]}`)
	partial := refreshAndBuild(t, origin, profile, out).Artifact.ID
	read(partial, 300, 299)
	send(partial, "d")
	checkProtection(299)
	read(partial, 299, 299)

	// The higher-priority list absorbs all imported suffixes on the next build.
	// Its route must not gain reject just because narrower manual rules used it.
	postJSON(t, origin+"/v1/lists/"+base.List.ID+"/update", `{"title":"Initial","domains":["example.org"]}`)
	overlap := refreshAndBuild(t, origin, profile, out).Artifact.ID
	read(overlap, 299, 0)
	send(overlap, "f")
	checkProtection(0)
	read(overlap, 0, 0)
}
