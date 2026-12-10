package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/Muratovnik/routevane/internal/application"
	"github.com/Muratovnik/routevane/internal/deployers/keenetic/keenetictest"
)

// hostRoutingDialer sends each device address to its own double, so one server
// can reach several routers that each answer differently.
type hostRoutingDialer map[string]string

func (d hostRoutingDialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	target, ok := d[host]
	if !ok {
		return nil, errors.New("no device double answers this address")
	}
	return (&net.Dialer{}).DialContext(ctx, network, target)
}

// keyedTestSecrets stands in for the operating system's store, so this test
// never writes to the workstation's credential manager.
type keyedTestSecrets struct {
	mu      sync.Mutex
	secrets map[string]string
}

func (*keyedTestSecrets) Available() bool { return true }

func (s *keyedTestSecrets) PutSecret(_ context.Context, key, _, secret string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.secrets[key] = secret
	return nil
}

func (s *keyedTestSecrets) Secret(_ context.Context, key string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	secret, ok := s.secrets[key]
	if !ok {
		return "", application.ErrNotFound
	}
	return secret, nil
}

func (s *keyedTestSecrets) DeleteSecret(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.secrets, key)
	return nil
}

func (s *keyedTestSecrets) held(deviceID string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.secrets["Routevane device "+deviceID]
}

// Saving a router password signs in to the router first, read-only. A password
// the router refuses is not kept; one it accepts is kept and said to be
// verified; a missing interface or an unreachable router keeps the password and
// says what could not be checked. The routers are never changed, and the log
// names the route, the result and the code only.
func TestSavingARouterPasswordChecksItWithAReadOnlyLoginFirst(t *testing.T) {
	newer := newFakeKeeneticDevice()
	// The KeeneticOS 5.2 login (ADR 0058).
	newer.ndw4 = &keenetictest.NDW4{Login: deviceUser, Password: devicePassword, Salt: []byte("0123456789abcdef"), Iterations: 2, MemoryKiB: 8}
	newerServer := httptest.NewServer(newer.handler())
	defer newerServer.Close()
	older := newFakeKeeneticDevice()
	olderServer := httptest.NewServer(older.handler())
	defer olderServer.Close()
	closed, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedAddress := closed.Addr().String()

	secrets := &keyedTestSecrets{secrets: map[string]string{}}
	deps := runtimeDeps{
		DeviceDialer: hostRoutingDialer{
			"10.255.0.1": newerServer.Listener.Addr().String(),
			"10.255.0.2": olderServer.Listener.Addr().String(),
			"10.255.0.3": closedAddress,
		},
		Secrets: secrets,
	}
	origin, stop, done, stderr := startServeServer(t, writeAlphaBetaCatalog(t), filepath.Join(t.TempDir(), "data"), deps)
	defer func() {
		stop()
		if code := <-done; code != 0 {
			t.Errorf("serve=%d stderr=%s", code, stderr.String())
		}
	}()
	// The port is released only now, so the server cannot have taken it: a
	// dial to the switched-off router finds nothing listening.
	if err := closed.Close(); err != nil {
		t.Fatal(err)
	}

	register := func(name, address, interfaceName string) string {
		t.Helper()
		body, err := json.Marshal(map[string]string{"target_id": "keenetic", "name": name, "address": address, "account": deviceUser, "interface": interfaceName})
		if err != nil {
			t.Fatal(err)
		}
		var created struct {
			Device application.Device `json:"device"`
		}
		if err := json.Unmarshal(postJSON(t, origin+"/v1/devices", string(body)), &created); err != nil || created.Device.ID == "" {
			t.Fatalf("register %s: %+v err=%v", name, created, err)
		}
		return created.Device.ID
	}
	save := func(id, password string) (int, map[string]any) {
		t.Helper()
		body, err := json.Marshal(map[string]string{"credential": password})
		if err != nil {
			t.Fatal(err)
		}
		response := postGuardedBody(t, origin+"/v1/devices/"+id+"/credential", string(body))
		var decoded map[string]any
		if err := json.Unmarshal(response.body, &decoded); err != nil {
			t.Fatalf("status=%d body=%s err=%v", response.status, response.body, err)
		}
		return response.status, decoded
	}
	stored := func(reply map[string]any) bool {
		device, _ := reply["device"].(map[string]any)
		flag, _ := device["credential_stored"].(bool)
		return flag
	}
	verification := func(reply map[string]any) (string, string) {
		check, _ := reply["verification"].(map[string]any)
		result, _ := check["result"].(string)
		code, _ := check["code"].(string)
		return result, code
	}
	listed := func(id string) bool {
		t.Helper()
		response := httpGet(t, origin+"/v1/devices", nil)
		var registry struct {
			Devices []application.DeviceCard `json:"devices"`
		}
		if err := json.Unmarshal(response.body, &registry); err != nil {
			t.Fatalf("list status=%d body=%s err=%v", response.status, response.body, err)
		}
		for _, device := range registry.Devices {
			if device.ID == id {
				return device.CredentialStored
			}
		}
		t.Fatalf("device %s is not listed", id)
		return false
	}

	router := register("Home router", "http://10.255.0.1", deviceInterfaceName)
	const refusedSecret = "not-the-device-secret"

	// The router refuses the password: nothing is stored, and the refusal names
	// the field to fix.
	status, reply := save(router, refusedSecret)
	if status != http.StatusUnprocessableEntity || reply["error"] != "device_auth_rejected" || reply["field"] != "credential" {
		t.Fatalf("a refused password: status=%d reply=%v", status, reply)
	}
	if secrets.held(router) != "" || listed(router) {
		t.Fatal("a password the router refused was stored")
	}

	// The router accepts it: stored and verified.
	status, reply = save(router, devicePassword)
	if result, code := verification(reply); status != http.StatusOK || !stored(reply) || result != "verified" || code != "" {
		t.Fatalf("an accepted password: status=%d reply=%v", status, reply)
	}
	if secrets.held(router) != devicePassword || !listed(router) {
		t.Fatal("an accepted password was not stored")
	}

	// The login succeeds but the interface is not on the router: the password is
	// right, so it is kept, and the answer says what else to fix.
	wrongInterface := register("Second router", "http://10.255.0.2", "Wireguard9")
	status, reply = save(wrongInterface, devicePassword)
	if result, code := verification(reply); status != http.StatusOK || !stored(reply) || result != "interface_missing" || code != "device_interface_missing" {
		t.Fatalf("a missing interface: status=%d reply=%v", status, reply)
	}
	if secrets.held(wrongInterface) != devicePassword {
		t.Fatal("a password for a router without that interface was not stored")
	}

	// Nothing answers: the password is kept and said to be unchecked.
	unreachable := register("Switched-off router", "http://10.255.0.3", deviceInterfaceName)
	status, reply = save(unreachable, refusedSecret)
	if result, code := verification(reply); status != http.StatusOK || !stored(reply) || result != "unverified" || code != "device_unreachable" {
		t.Fatalf("an unreachable router: status=%d reply=%v", status, reply)
	}
	if secrets.held(unreachable) != refusedSecret {
		t.Fatal("a password for an unreachable router was not stored")
	}

	// Each check was a login and reads only.
	for name, device := range map[string]*fakeKeeneticDevice{"newer": newer, "older": older} {
		if routes, restores := device.snapshot(); device.applyCount() != 0 || restores != 0 || routes != 0 {
			t.Fatalf("checking a password changed the %s router: applies=%d restores=%d routes=%d", name, device.applyCount(), restores, routes)
		}
	}

	logs := stderr.String()
	for _, want := range []string{`"route":"devices.credential"`, `"code":"device_auth_rejected"`, `"result":"interface_missing"`, `"code":"device_unreachable"`} {
		if !strings.Contains(logs, want) {
			t.Fatalf("the log lacks %s: %s", want, logs)
		}
	}
	for _, secret := range []string{refusedSecret, devicePassword, "10.255.0.", "127.0.0.1:" + strings.Split(closedAddress, ":")[1], "authentication status", "ndm_session"} {
		if strings.Contains(logs, secret) {
			t.Fatalf("the log carries %q: %s", secret, logs)
		}
	}
}

func TestKeeneticTokenUsesOnlyTheTokenHeaderAndCanBeRevoked(t *testing.T) {
	const token = "issued-on-local-router-for-this-test"
	const rejected = "revoked-local-router-token"
	device := newFakeKeeneticDevice()
	device.authenticated = true
	base := device.handler()
	var loginAttempts atomic.Int32
	router := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/auth") {
			loginAttempts.Add(1)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if r.Header.Get("X-NDMA-TKN") != token {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if r.URL.Path == "/rci/show/version" {
			writeDeviceJSON(w, map[string]string{"release": "5.2.0", "model": "test", "manufacturer": "Keenetic"})
			return
		}
		base.ServeHTTP(w, r)
	}))
	defer router.Close()
	secrets := &keyedTestSecrets{secrets: map[string]string{}}
	resolver := &hostAddressResolver{}
	resolver.set(map[string][]string{"youtube.expiry.test": {"192.0.2.10"}})
	origin, stop, done, stderr := startServeServer(t, filepath.Join("..", "..", "testdata", "expiry", "catalog"), filepath.Join(t.TempDir(), "data"), runtimeDeps{DeviceDialer: redirectDialer{target: router.Listener.Addr().String()}, Secrets: secrets, Resolver: resolver})
	defer func() {
		stop()
		if code := <-done; code != 0 {
			t.Errorf("serve=%d", code)
		}
	}()
	created := postJSON(t, origin+"/v1/devices", `{"name":"Lab","target_id":"keenetic","address":"http://10.255.0.1","account":"admin","interface":"Wireguard0"}`)
	var reg struct{ Device application.Device }
	if err := json.Unmarshal(created, &reg); err != nil || reg.Device.ID == "" {
		t.Fatalf("register: %s", created)
	}
	endpoint := origin + "/v1/devices/" + reg.Device.ID + "/credential"
	save := func(value string) httpResponse {
		raw, _ := json.Marshal(map[string]string{"credential": value, "credential_kind": "token"})
		return postGuardedBody(t, endpoint, string(raw))
	}
	if r := save(rejected); r.status != 422 || !strings.Contains(string(r.body), "device_auth_rejected") {
		t.Fatalf("revoked: %d %s", r.status, r.body)
	}
	if r := save(token); r.status != 200 || !strings.Contains(string(r.body), `"credential_kind":"token"`) || !strings.Contains(string(r.body), `"result":"verified"`) || strings.Contains(string(r.body), token) {
		t.Fatalf("save token: %d", r.status)
	}
	profile, out, _ := createProfileOutput(t, origin, "Video", "keenetic", "youtube")
	artifact := refreshAndBuild(t, origin, profile, out).Artifact.ID
	url := origin + "/v1/artifacts/" + artifact + "/deploy"
	send := func(v map[string]any) httpResponse {
		raw, _ := json.Marshal(v)
		return postGuardedBody(t, url, string(raw))
	}
	typed := map[string]any{"device": "http://10.255.0.1", "interface": deviceInterfaceName, "token": token}
	if r := send(typed); r.status != 200 {
		t.Fatalf("one-use token: %d %s", r.status, r.body)
	}
	typed["password"] = devicePassword
	if r := send(typed); r.status != 400 {
		t.Fatalf("ambiguous credentials: %d", r.status)
	}
	saved := map[string]any{"device_id": reg.Device.ID, "expected_connection": map[string]string{"device": reg.Device.Address, "username": reg.Device.Account, "interface": deviceInterfaceName}, "confirm": true, "attempt_id": strings.Repeat("a", 32)}
	if r := send(saved); r.status != 200 || !strings.Contains(string(r.body), `"applied":true`) {
		t.Fatalf("saved token send: %d %s", r.status, r.body)
	}
	postJSON(t, endpoint+"/remove", `{}`)
	delete(saved, "attempt_id")
	delete(saved, "confirm")
	if r := send(saved); r.status == 200 {
		t.Fatal("removed token still used")
	}
	secrets.mu.Lock()
	held := len(secrets.secrets)
	secrets.mu.Unlock()
	if held != 0 || loginAttempts.Load() != 0 || strings.Contains(stderr.String(), token) || strings.Contains(stderr.String(), rejected) {
		t.Fatalf("token lifecycle: held=%d password login attempts=%d", held, loginAttempts.Load())
	}
}
