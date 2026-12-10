package main

import (
	"context"
	"net"
	"net/http"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/application"
)

// startServeServer raises the serve process and blocks until its /health
// endpoint answers, which is the one lifecycle every serve e2e test needs:
// listen on a free loopback port, launch runWithDeps in a goroutine, confirm
// the process actually called the listener factory with the expected
// default address, then poll /health until it answers 200 or a deadline
// elapses.
//
// deps carries whatever a scenario needs to vary (Resolver, Now, the feed
// seams, and so on); Context, Listen, and SignalContext belong to this shared
// lifecycle and are set here, overwriting whatever the caller left in them.
func startServeServer(t *testing.T, catalog, data string, deps runtimeDeps, extraArgs ...string) (string, context.CancelFunc, <-chan int, *syncBuffer) {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	stdout, stderr := &syncBuffer{}, &syncBuffer{}
	done := make(chan int, 1)
	type listenCall struct{ network, address string }
	called := make(chan listenCall, 1)
	if deps.Secrets == nil && !testBuild {
		deps.Secrets = newTestSecrets()
	}
	deps.Context = ctx
	deps.Listen = func(network, address string) (net.Listener, error) {
		called <- listenCall{network, address}
		return listener, nil
	}
	deps.SignalContext = func(parent context.Context) (context.Context, context.CancelFunc) { return parent, func() {} }
	go func() {
		args := append([]string{"serve", "--catalog-dir", catalog, "--data-dir", data}, extraArgs...)
		done <- runWithDeps(stdout, stderr, args, deps)
	}()
	startup := time.NewTimer(10 * time.Second)
	defer startup.Stop()
	select {
	case call := <-called:
		if call.network != "tcp4" || call.address != "127.0.0.1:8765" {
			cancel()
			t.Fatalf("listen arguments=%#v", call)
		}
	case code := <-done:
		cancel()
		_ = listener.Close()
		t.Fatalf("serve exited before listening: code=%d stdout=%s stderr=%s", code, stdout.String(), stderr.String())
	case <-startup.C:
		cancel()
		_ = listener.Close()
		t.Fatalf("serve did not call listener factory: stdout=%s stderr=%s", stdout.String(), stderr.String())
	}
	origin := "http://" + listener.Addr().String()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		response, err := http.Get(origin + "/health")
		if err == nil {
			response.Body.Close()
			if response.StatusCode == http.StatusOK {
				stop := func() {
					// Every serve E2E uses the process-wide default client. Close its
					// pooled test connections before asking the server to shut down so
					// a previous request cannot keep the lifecycle oracle alive until
					// the production five-second shutdown deadline.
					http.DefaultClient.CloseIdleConnections()
					cancel()
				}
				return origin, stop, done, stderr
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	t.Fatalf("server did not start: stdout=%s stderr=%s", stdout.String(), stderr.String())
	return "", nil, nil, nil
}

// testSecrets keeps saved passwords in the test, never in the workstation's
// credential store.
type testSecrets struct {
	mu      sync.Mutex
	secrets map[string]string
}

func newTestSecrets() *testSecrets { return &testSecrets{secrets: map[string]string{}} }

func (*testSecrets) Available() bool { return true }
func (s *testSecrets) PutSecret(_ context.Context, key, _, secret string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.secrets[key] = secret
	return nil
}
func (s *testSecrets) Secret(_ context.Context, key string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	secret, ok := s.secrets[key]
	if !ok {
		return "", application.ErrNotFound
	}
	return secret, nil
}
func (s *testSecrets) DeleteSecret(_ context.Context, key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.secrets, key)
	return nil
}

func TestTestModeOnlyExposesTheOwningFixtureIdentity(t *testing.T) {
	const id = "this-go-test"
	t.Setenv("ROUTEVANE_FIXTURE_ID", id)
	origin, cancel, done, stderr := startServeServer(t, writeAlphaBetaCatalog(t), filepath.Join(t.TempDir(), "data"), runtimeDeps{})
	defer func() {
		cancel()
		if code := <-done; code != 0 {
			t.Errorf("serve=%d stderr=%s", code, stderr.String())
		}
	}()
	resp, err := http.Get(origin + "/")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	want := ""
	if testBuild {
		want = id
	}
	if got := resp.Header.Get("X-Routevane-Fixture-ID"); got != want {
		t.Fatalf("fixture identity = %q, want %q (test build=%v)", got, want, testBuild)
	}
}
