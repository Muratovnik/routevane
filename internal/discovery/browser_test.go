package discovery

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/Muratovnik/routevane/internal/domain"
)

// The discovery browser is an owned external dependency, exactly like the
// Playwright browsers the web gate uses. These tests run in the browser gate,
// which sets ROUTEVANE_BROWSER, and skip in Go-only checks where it is unset.
// The web unit gate separately requires its pinned browser.
func browserPath(t *testing.T) string {
	t.Helper()
	path := DefaultBrowserPath()
	if path == "" {
		t.Skip("set ROUTEVANE_BROWSER to a Chromium-family executable to run the discovery browser tests")
	}
	return path
}

type pageFixture struct {
	server *httptest.Server
	pin    string
	hosts  map[string][]netip.Addr
}

// newPageFixture serves one page whose subresources live on a same-site host, a
// third-party host, and a host that resolves into a private network.
func newPageFixture(t *testing.T) *pageFixture {
	t.Helper()
	certificate, pin := selfSignedCertificate(t)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/start":
			http.Redirect(w, r, "/", http.StatusFound)
		case "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(`<!doctype html><html><head><title>page</title>` +
				`<link rel="stylesheet" href="https://static.page.test/site.css">` +
				`</head><body>` +
				`<img src="https://cdn.thirdparty.test/pixel.png" alt="">` +
				`<img src="https://internal.thirdparty.test/pixel.png" alt="">` +
				`<script src="https://api.page.test/app.js"></script>` +
				`</body></html>`))
		case "/site.css":
			w.Header().Set("Content-Type", "text/css")
			_, _ = w.Write([]byte("body{color:#000}"))
		case "/app.js":
			w.Header().Set("Content-Type", "text/javascript")
			_, _ = w.Write([]byte("void 0;"))
		default:
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte{0x89, 0x50, 0x4e, 0x47})
		}
	})
	server := httptest.NewUnstartedServer(handler)
	server.TLS = &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS12}
	server.StartTLS()
	t.Cleanup(server.Close)
	return &pageFixture{
		server: server,
		pin:    pin,
		hosts: map[string][]netip.Addr{
			"page.test":                {netip.MustParseAddr("203.0.113.10")},
			"static.page.test":         {netip.MustParseAddr("203.0.113.11")},
			"api.page.test":            {netip.MustParseAddr("203.0.113.12")},
			"cdn.thirdparty.test":      {netip.MustParseAddr("203.0.113.20")},
			"internal.thirdparty.test": {netip.MustParseAddr("10.1.2.3")},
		},
	}
}

func (f *pageFixture) options(t *testing.T) BrowserOptions {
	t.Helper()
	address := f.server.Listener.Addr().String()
	rules := make([]string, 0, len(f.hosts))
	for host := range f.hosts {
		rules = append(rules, "MAP "+host+" "+address)
	}
	return BrowserOptions{
		ExecPath:          browserPath(t),
		UserDataParent:    t.TempDir(),
		Timeout:           60 * time.Second,
		Resolver:          fixtureResolver(f.hosts),
		Dialer:            loopbackFixtureDialer{target: address},
		HostResolverRules: strings.Join(rules, ","),
		TrustedSPKI:       []string{f.pin},
	}
}

type fixtureResolver map[string][]netip.Addr

func (r fixtureResolver) LookupNetIP(_ context.Context, _, host string) ([]netip.Addr, error) {
	addresses, ok := r[host]
	if !ok {
		return nil, fmt.Errorf("no fixture answer for %q", host)
	}
	return append([]netip.Addr(nil), addresses...), nil
}

type loopbackFixtureDialer struct{ target string }

func (d loopbackFixtureDialer) DialContext(ctx context.Context, network, _ string) (net.Conn, error) {
	dialer := &net.Dialer{}
	return dialer.DialContext(ctx, network, d.target)
}

func TestLoadPageObservesSameSiteAndThirdPartyHostsAndRefusesTheLocalNetwork(t *testing.T) {
	fixture := newPageFixture(t)
	target, err := NormalizeTarget("https://page.test/start")
	if err != nil {
		t.Fatal(err)
	}
	page, err := LoadPage(context.Background(), target, fixture.options(t))
	if err != nil {
		t.Fatalf("load = %v (hosts=%v blocked=%v)", err, page.Hosts, page.Blocked)
	}
	if page.FinalURL != "https://page.test/" {
		t.Fatalf("final URL = %q, want the redirect destination https://page.test/", page.FinalURL)
	}
	for _, host := range []string{"page.test", "static.page.test", "api.page.test", "cdn.thirdparty.test"} {
		if !containsHost(page.Hosts, host) {
			t.Fatalf("host %q was not observed: %v", host, page.Hosts)
		}
	}
	// The host that resolves into a private network is refused by the proxy, so
	// the browser never opened a connection to it.
	if reason := page.Blocked["internal.thirdparty.test"]; reason != RefusedLocalDestination {
		t.Fatalf("blocked = %#v", page.Blocked)
	}
	if containsHost(page.Hosts, "internal.thirdparty.test") {
		t.Fatalf("a refused host must not appear as contacted: %v", page.Hosts)
	}
	if page.Requests == 0 || page.Bytes == 0 {
		t.Fatalf("session recorded no traffic: %#v", page)
	}

	// The isolated temporary profile is removed on success.
	if _, err := os.Stat(page.ProfileDir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("temporary profile survived the session: %v", err)
	}
	if page.CleanupError != "" {
		t.Fatalf("a successful cleanup must not report an error: %q", page.CleanupError)
	}

	draft, err := BuildDraft(DraftRequest{Target: target, ListID: "page", Page: page})
	if err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{"api.page.test", "page.test", "static.page.test"} {
		if !containsHost(draft.AcceptedHosts, host) {
			t.Fatalf("same-site host %q did not reach the draft: %v", host, draft.AcceptedHosts)
		}
	}
	for _, candidate := range draft.Candidates {
		if SameSite(target.RegistrableDomain, candidate.Host) {
			t.Fatalf("a same-site host was recorded as a candidate: %#v", candidate)
		}
	}
	if !containsHost(candidateHostsOf(draft), "cdn.thirdparty.test") {
		t.Fatalf("third-party host must stay a candidate: %#v", draft.Candidates)
	}
	if containsHost(draft.AcceptedHosts, "cdn.thirdparty.test") || containsHost(draft.AcceptedHosts, "internal.thirdparty.test") {
		t.Fatalf("a third party reached the draft: %v", draft.AcceptedHosts)
	}
}

func TestLoadPageRemovesItsProfileWhenTheSessionFails(t *testing.T) {
	fixture := newPageFixture(t)
	options := fixture.options(t)
	// No resolver answer exists for this host, so the proxy refuses it and the
	// navigation fails.
	target, err := NormalizeTarget("https://unmapped.test/")
	if err != nil {
		t.Fatal(err)
	}
	page, err := LoadPage(context.Background(), target, options)
	if err == nil {
		t.Fatalf("a page that cannot load must report an error: %#v", page)
	}
	if page.ProfileDir == "" {
		t.Fatal("a failed session must still report which profile it used")
	}
	if _, statErr := os.Stat(page.ProfileDir); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("temporary profile survived a failed session: %v", statErr)
	}
	entries, readErr := os.ReadDir(options.UserDataParent)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if len(entries) != 0 {
		t.Fatalf("failed session left %d entries behind", len(entries))
	}
}

func TestLoadPageRemovesItsProfileWhenTheSessionIsCancelled(t *testing.T) {
	fixture := newPageFixture(t)
	options := fixture.options(t)
	target, err := NormalizeTarget("https://page.test/")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	page, err := LoadPage(ctx, target, options)
	if err == nil {
		t.Fatal("a cancelled session must report an error")
	}
	if page.ProfileDir != "" {
		if _, statErr := os.Stat(page.ProfileDir); !errors.Is(statErr, os.ErrNotExist) {
			t.Fatalf("temporary profile survived a cancelled session: %v", statErr)
		}
	}
	entries, readErr := os.ReadDir(options.UserDataParent)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if len(entries) != 0 {
		t.Fatalf("cancelled session left %d entries behind", len(entries))
	}
}

func TestLoadPageRefusesAnUnconfiguredBrowser(t *testing.T) {
	target, err := NormalizeTarget("https://page.test/")
	if err != nil {
		t.Fatal(err)
	}
	for _, unusable := range unusableBrowserPaths(t) {
		profiles := t.TempDir()
		_, err := LoadPage(context.Background(), target, BrowserOptions{ExecPath: unusable.path, UserDataParent: profiles})
		assertBrowserRefused(t, err, unusable, profiles)
	}
}

// Each refusal says why it happened, so an operator can tell a path that was
// never given from a wrong one, a missing file from a directory, and either
// from a file the platform will not start as it is. A path that was given is
// never reported as not configured.
func TestResolveBrowserExecutableExplainsEachRefusal(t *testing.T) {
	unusable := unusableBrowserPaths(t)
	for _, want := range unusable {
		_, err := resolveBrowserExecutable(want.path)
		assertRefusal(t, err, want)
		message := err.Error()
		for _, other := range unusable {
			if other.detail != want.detail && strings.Contains(message, other.detail) {
				t.Fatalf("refusing %q = %q also claims %q", want.path, message, other.detail)
			}
		}
		if want.path != "" && strings.Contains(message, "not configured") {
			t.Fatalf("the given path %q is reported as not configured: %q", want.path, message)
		}
	}
}

// The launcher looks a bare name up on the search path, so checking the name
// in the working directory could approve one file while another starts. The
// working directory and the search path here both hold an executable file of
// the same name; only the working-directory file may come back, as an absolute
// path.
func TestResolveBrowserExecutableUsesTheWorkingDirectoryNotTheSearchPath(t *testing.T) {
	name := browserStubName("fake-browser")
	onlyOnSearchPath := browserStubName("search-path-browser")
	workDir, searchDir := t.TempDir(), t.TempDir()
	// Every copy is executable, so only the resolution decides which one comes
	// back, and a search-path lookup would choose the ones in searchDir.
	writeBrowserStub(t, filepath.Join(workDir, name), 0o700)
	writeBrowserStub(t, filepath.Join(workDir, "bin", name), 0o700)
	writeBrowserStub(t, filepath.Join(searchDir, name), 0o700)
	writeBrowserStub(t, filepath.Join(searchDir, onlyOnSearchPath), 0o700)
	t.Chdir(workDir)
	t.Setenv("PATH", searchDir)
	// The decoy is real: a search-path lookup finds it.
	if found, err := exec.LookPath(onlyOnSearchPath); err != nil || filepath.Dir(found) != searchDir {
		t.Fatalf("lookup of the search-path decoy = %q, %v; want a file in %s", found, err, searchDir)
	}
	workingDirectory, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct{ given, want string }{
		{name, filepath.Join(workingDirectory, name)},
		{"." + string(filepath.Separator) + name, filepath.Join(workingDirectory, name)},
		{filepath.Join("bin", name), filepath.Join(workingDirectory, "bin", name)},
	}
	for _, testCase := range cases {
		got, err := resolveBrowserExecutable(testCase.given)
		if err != nil || got != testCase.want {
			t.Fatalf("resolveBrowserExecutable(%q) = %q, %v; want %q", testCase.given, got, err, testCase.want)
		}
	}

	_, err = resolveBrowserExecutable(onlyOnSearchPath)
	if !errors.Is(err, ErrBrowserUnavailable) {
		t.Fatalf("a name found only on the search path: err = %v, want ErrBrowserUnavailable", err)
	}
	message := err.Error()
	if !strings.Contains(message, filepath.Join(workingDirectory, onlyOnSearchPath)) || !strings.Contains(message, `"`+onlyOnSearchPath+`"`) {
		t.Fatalf("refusal %q does not name the checked path and the value as given", message)
	}
	if strings.Contains(message, searchDir) {
		t.Fatalf("refusal %q names the search path", message)
	}
}

// LoadPage and RunScenario start the file they checked. The working directory
// holds an executable stub that is not a real program, so it passes the check,
// and the search path offers a different stub of the same name. Starting either
// fails, and the failure names the file that was actually started: only the
// absolute working-directory path is acceptable, and the profile is still
// removed.
func TestBrowserSessionsStartTheFileTheyChecked(t *testing.T) {
	name := browserStubName("fake-browser")
	workDir, searchDir := t.TempDir(), t.TempDir()
	writeBrowserStub(t, filepath.Join(workDir, name), 0o700)
	writeBrowserStub(t, filepath.Join(searchDir, name), 0o700)
	t.Chdir(workDir)
	t.Setenv("PATH", searchDir)
	workingDirectory, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	checked := filepath.Join(workingDirectory, name)
	target, err := NormalizeTarget("https://page.test/")
	if err != nil {
		t.Fatal(err)
	}

	for _, mode := range []string{"page", "scenario"} {
		t.Run(mode, func(t *testing.T) {
			profiles := t.TempDir()
			options := BrowserOptions{ExecPath: name, UserDataParent: profiles, Timeout: 30 * time.Second}
			var runErr error
			var cleanupError string
			if mode == "page" {
				page, loadErr := LoadPage(t.Context(), target, options)
				runErr, cleanupError = loadErr, page.CleanupError
			} else {
				scenario := Scenario{Target: target.URL, Steps: []Step{{ID: "open", Component: domain.ComponentCore, URL: target.URL, SettleSeconds: 1}}}
				evidence, scenarioErr := RunScenario(t.Context(), scenario, options)
				runErr, cleanupError = scenarioErr, evidence.CleanupError
			}
			if !errors.Is(runErr, ErrPageLoadFailed) {
				t.Fatalf("err = %v, want ErrPageLoadFailed from starting the stub", runErr)
			}
			if !strings.Contains(runErr.Error(), checked) || strings.Contains(runErr.Error(), searchDir) {
				t.Fatalf("launch failure %q does not name the checked file %s", runErr, checked)
			}
			if cleanupError != "" {
				t.Fatalf("cleanup error = %q", cleanupError)
			}
			entries, readErr := os.ReadDir(profiles)
			if readErr != nil {
				t.Fatal(readErr)
			}
			if len(entries) != 0 {
				t.Fatalf("a failed launch left %d profile entries behind", len(entries))
			}
		})
	}
}

func TestDefaultBrowserPathReportsTheVariableWithoutCheckingIt(t *testing.T) {
	existingDirectory := t.TempDir()
	missing := filepath.Join(t.TempDir(), "no-such-browser")
	cases := []struct {
		name  string
		value string
		want  string
	}{
		{"empty", "", ""},
		// Neither path names a runnable file. Refusing them is the consumers'
		// job, so here they come back unchanged instead of as "not configured".
		{"missing file", missing, missing},
		{"directory", existingDirectory, existingDirectory},
		{"redundant elements", "dir/./x/../browser", filepath.FromSlash("dir/browser")},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Setenv("ROUTEVANE_BROWSER", testCase.value)
			if got := DefaultBrowserPath(); got != testCase.want {
				t.Fatalf("DefaultBrowserPath() = %q, want %q", got, testCase.want)
			}
		})
	}
	t.Run("unset", func(t *testing.T) {
		// Setenv first so the original value is restored after the unset.
		t.Setenv("ROUTEVANE_BROWSER", "")
		if err := os.Unsetenv("ROUTEVANE_BROWSER"); err != nil {
			t.Fatal(err)
		}
		if got := DefaultBrowserPath(); got != "" {
			t.Fatalf("DefaultBrowserPath() = %q, want empty", got)
		}
	})
}

// A variable that names nothing runnable reaches the page load as that path, so
// the operator learns which value is wrong instead of being told that none is
// set.
func TestLoadPageRefusesAMisconfiguredBrowserVariableByItsPath(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "no-such-browser")
	t.Setenv("ROUTEVANE_BROWSER", missing)
	target, err := NormalizeTarget("https://page.test/")
	if err != nil {
		t.Fatal(err)
	}
	profiles := t.TempDir()
	_, err = LoadPage(context.Background(), target, BrowserOptions{ExecPath: DefaultBrowserPath(), UserDataParent: profiles})
	assertBrowserRefused(t, err, unusableBrowser{path: missing, detail: "does not exist or cannot be read"}, profiles)
}

// unusableBrowser is an executable path no browser can start from, with the
// detail its refusal gives. Decoy, when set, is a file a launcher could start
// in its place, which the refusal must never name.
type unusableBrowser struct {
	path   string
	detail string
	decoy  string
}

// unusableBrowserPaths returns one unusable path of each refusal kind: none at
// all, one that does not exist, one that names a directory, and a regular file
// the platform will not start as it is. The paths are absolute, so a refusal
// names them unchanged, and they live outside any profile parent a test passes,
// so that parent stays empty on refusal.
func unusableBrowserPaths(t *testing.T) []unusableBrowser {
	t.Helper()
	directory := t.TempDir()
	// Unix starts only a file with an execute bit. Windows starts only a name
	// with an executable extension and completes a name that lacks one, so the
	// sibling that has it would start instead of the file that was checked.
	notExecutable := unusableBrowser{path: filepath.Join(directory, "stub"), detail: "is not an executable file"}
	writeBrowserStub(t, notExecutable.path, 0o600)
	if runtime.GOOS == "windows" {
		notExecutable.decoy = notExecutable.path + ".exe"
		writeBrowserStub(t, notExecutable.decoy, 0o700)
	}
	return []unusableBrowser{
		{path: "", detail: "no path was given"},
		{path: filepath.Join(directory, "no-such-browser"), detail: "does not exist or cannot be read"},
		{path: directory, detail: "is not a regular file"},
		notExecutable,
	}
}

// assertRefusal checks what every refusal of an unusable path carries: the
// ErrBrowserUnavailable identity, the refused path, the reason, and never the
// name of a file that was not checked.
func assertRefusal(t *testing.T, err error, want unusableBrowser) {
	t.Helper()
	if !errors.Is(err, ErrBrowserUnavailable) {
		t.Fatalf("%q: err = %v, want ErrBrowserUnavailable", want.path, err)
	}
	message := err.Error()
	if !strings.Contains(message, want.path) || !strings.Contains(message, want.detail) {
		t.Fatalf("err = %q does not name the refused path %q with %q", message, want.path, want.detail)
	}
	if want.decoy != "" && strings.Contains(message, want.decoy) {
		t.Fatalf("err = %q names %s, which was never checked", message, want.decoy)
	}
}

// assertBrowserRefused checks the contract both consumers of an executable path
// share: a path that names nothing runnable is refused as ErrBrowserUnavailable,
// the refusal names that path and says why, and no profile was created for it.
func assertBrowserRefused(t *testing.T, err error, want unusableBrowser, profiles string) {
	t.Helper()
	assertRefusal(t, err, want)
	entries, readErr := os.ReadDir(profiles)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if len(entries) != 0 {
		t.Fatalf("refusing %q left %d profile entries behind", want.path, len(entries))
	}
}

// browserStubName returns base as a name the platform can start as a program:
// Windows starts only a name with an executable extension.
func browserStubName(base string) string {
	if runtime.GOOS == "windows" {
		return base + ".exe"
	}
	return base
}

// writeBrowserStub writes a regular file whose content no system runs as a
// program. Mode decides whether Unix treats it as executable.
func writeBrowserStub(t *testing.T, path string, mode os.FileMode) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("not a browser\n"), mode); err != nil {
		t.Fatal(err)
	}
}

func containsHost(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func selfSignedCertificate(t *testing.T) (tls.Certificate, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "routevane-discovery-test"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IPAddresses:           []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	publicKeyDER, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(publicKeyDER)
	certificate := tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
	return certificate, base64.StdEncoding.EncodeToString(digest[:])
}
