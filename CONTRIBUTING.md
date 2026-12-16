# Developing Routevane

This guide is for building and changing the source checkout. To run a downloaded
application, use the [user guide](README.md).

## Prerequisites

- Go 1.27.5 or a newer patch in the 1.27 line, as declared in [go.mod](go.mod).
- Node.js 24.19+ within the 24.x line. [.node-version](.node-version) pins the
  version used by CI; [web/package.json](web/package.json) declares the minimum.
- npm 11.17+ or npm 12; npm 13 is not supported yet.
- PowerShell 7.4+ on every development OS; Windows PowerShell 5.1 is not supported.
- Python 3.11+ and Git.

On Ubuntu with AppArmor user-namespace restrictions, the downloaded Chromium
also needs a working sandbox. If a trusted Google Chrome installation already
provides its root-owned SUID helper, set the following before `test-browser`:

```powershell
$env:CHROME_DEVEL_SANDBOX = '/opt/google/chrome/chrome-sandbox'
```

Otherwise follow the [Chromium sandbox setup](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md).
Do not disable the browser sandbox or AppArmor globally. On its disposable
GitHub-hosted VM, CI instead loads an in-memory AppArmor rule for the exact
pinned Chromium executable. The CI helper refuses to run on a developer host.

## First checkout

Run from the repository root:

```powershell
pwsh -NoLogo -NoProfile -File tools/dev.ps1 setup
pwsh -NoLogo -NoProfile -File tools/dev.ps1 install-hooks
pwsh -NoLogo -NoProfile -File tools/dev.ps1 setup-browser
pwsh -NoLogo -NoProfile -File tools/dev.ps1 check
pwsh -NoLogo -NoProfile -File tools/dev.ps1 test-browser
```

`setup` validates prerequisites before downloading Go/npm dependencies. It does
not install Git hooks or browser binaries. `install-hooks` installs the tracked
checkout-local hooks in the directory Git runs. When `core.hooksPath` comes from
your user or system Git configuration, that directory belongs to your own hook
manager: the hooks go to `.git/hooks` instead, and the manager has to run them
from there. If a managed Release Kit owner guard already occupies `commit-msg`,
use Git with `git hook list` support and register the subject check locally
before running `install-hooks`. The installer preserves that guard.

```sh
git config --local hook.routevane-subject.command "python tools/check_commit_message.py"
git config --local hook.routevane-subject.event commit-msg
git hook list commit-msg
```

`setup-browser` installs the pinned Chromium in the
checkout's ignored `.cache/browsers/`; on Linux it can also need elevated
package-manager permission for browser system libraries. No user browser profile
is used. Do not approve arbitrary dependency install scripts: approvals are
version-pinned in package.json.

A linked Git worktree shares the main checkout's Playwright browser cache by
default. Set `PLAYWRIGHT_BROWSERS_PATH` explicitly to choose another cache.
Run `tools/dev.ps1 setup` within each worktree to give Nuxt and Electron their
own dependencies and generated output. Linking `web/node_modules` to another
checkout would also share Nuxt's build directory. Run gates in the worktree
that contains the intended change and keep it until the gates finish.

When committing, the installed hook audits the actual index and runs its checks
in a fresh copy of the staged tree under `tmp/staged-check/`. Web and desktop
checks install the dependencies from that copy's lockfiles. Other edits and
untracked files in your checkout stay available during the run. A change to
the committing index or its parent during the checks requires another run.

`doctor` checks workflow YAML with the parser already pinned in `go.mod`; its
first run may populate the Go module/build caches. It needs no extra Python
package or installed frontend dependencies.

Personal settings for coding agents are not build prerequisites. The
[repository contract](AGENTS.md#start-and-tools) states which local files stay
private and which reviewed shared settings may be published. Keep personal
overrides, credentials, workstation paths, and internal reports out of the
source tree and out of public documentation links.

A deprecated transitive npm package warning is not an instruction to install a
different version or approve scripts. Investigate an audit failure; the security
gate must remain green.

Both npm `check` scripts audit their lockfiles, including development dependencies
and the shipped Electron runtime. High and critical findings fail the check;
lower severities remain in the report. `tools/dev.ps1 security` runs the Go and
npm security checks without rebuilding. Registry failures are errors, not clean
reports. Use `npm explain <package>` in the affected package directory to trace a
finding and review a compatible update; do not use `npm audit fix --force`.

## Check a staged commit

Stage the exact files you intend to commit. For changes that affect a product
or tooling check, prepare the staged tree before committing.

```powershell
git show HEAD:tools/check_staged.py | python -
git commit
```

The command runs the applicable development checks in a temporary Git checkout
and records their success for the tree and its parent. A documentation-only
commit can skip this preparation. The hook runs the staged audit and repository
check directly for those changes.

Web and desktop preparation installs dependencies into the temporary checkout
with npm's offline package resolution. Populate the cache through the normal
setup commands before retrying a cache miss. This npm setting applies to package
resolution. Dependency scripts can make their own requests and the development
checks still run their registry audits. Web checks use the pinned Chromium from
setup.

The hook uses the committed verifier and audit program to check the candidate.
If you stage a change or update the parent commit, prepare the new candidate.
For path-limited commits or Git's automatic staging options, the record must
match the tree Git actually prepares. Use the staged workflow above when those
options would produce a different tree. After switching to a revision with a
different hook, run that revision's hook installation command. When backporting
this hook, apply the verifier commit before the hook update.

## Run and build

### Desktop application

From a clean checkout, `tools/dev.ps1 setup` installs the pinned web and desktop
build dependencies. If web dependencies are already installed,
`tools/dev.ps1 setup-desktop` installs just Electron and its packaging tools.

```powershell
pwsh -NoLogo -NoProfile -File tools/dev.ps1 desktop
pwsh -NoLogo -NoProfile -File tools/dev.ps1 package-desktop
pwsh -NoLogo -NoProfile -File tools/dev.ps1 test-desktop
```

On Windows `desktop.cmd` runs the first command. It builds the embedded frontend
and Go executable and opens Electron. `package-desktop` creates the native package
under `.cache/desktop/` (`win-unpacked/` on Windows). Open `Routevane.exe` on Windows
or the application bundle on macOS; distribute the entire package, not the EXE
alone. This local package is unsigned, and unpacked directory builds do not offer
application updates. `test-desktop` builds and drives that package with fresh
data, including tray, repeat-launch, persistence and process cleanup. The shell
has no HMR; the browser development session below remains available.

Desktop Close hides to the tray; Quit stops owned work. Preferences and data are
stored in Electron's `Routevane` user-data directory (on Windows,
`%APPDATA%/Routevane/`, with the database under `data/`). An upgrade does not write
data into the installation folder. Old checkout `data/` and `.cache/dev-data/`
are not moved automatically. Use configuration export/import or an explicit
`ROUTEVANE_DESKTOP_DATA` directory while its previous server is stopped.
`ROUTEVANE_DESKTOP_PROFILE` isolates display preferences and the desktop instance
lock for development/tests. Never point two writers at the same data directory.

The Go CLI still builds and runs independently, with no Electron runtime required.
Scheduled source refresh is in Go; it continues while the desktop is in the tray.
Building the Windows installer and exercising its update path are release steps
described in [releasing](docs/releasing.md#windows-desktop-installer).

### Browser development and CLI

For everyday development, run from the repository root:

```powershell
pwsh -NoLogo -NoProfile -File tools/dev.ps1 dev
```

On Windows, double-click **dev.cmd** or run `./dev.cmd`. After dependency
setup, `npm run dev` from `web/` starts the same development session.
The UI opens at `http://127.0.0.1:8765`:

- Vue and CSS edits use Nuxt/Vite hot module replacement; no Go or static UI
  rebuild is needed. Template/style edits normally preserve the current draft.
- Go source, `go.mod`, `go.sum`, and catalog edits trigger a debounced backend
  rebuild/restart. Compilation errors stay in the terminal while the previous
  backend keeps running; saving a corrected file retries automatically.
  Reload or repeat the UI action to see changed backend behavior.
- The UI proxies `/v1` and `/health` to a separate, automatically selected
  loopback API port. Use the printed UI address, not the backend's embedded UI.
  The proxy checks the UI Host and Origin before translating them; production
  Host/Origin checks and CORS behavior are unchanged.
- Development data lives in `.cache/dev-data/`, separate from the ordinary
  application's `data/`. It survives restarts; preserve it if you want to keep
  your development profiles when cleaning `.cache/`.
- Ctrl+C stops both owned servers. On Windows they are also terminated if the
  development console closes abruptly; the supervisor fails startup rather than
  leave a server running when it cannot establish that ownership. An occupied UI
  port is an error, not permission to reuse or terminate another process. Use
  `dev -Port 9000` or `./dev.cmd 9000` to choose a different port; `dev -NoBrowser`
  skips opening the browser.

The existing Python toolchain supervises the two processes and watches only Go
and catalog inputs; the pinned Nuxt/Vite toolchain owns frontend watching and
its [development proxy](https://vite.dev/config/server-options#server-proxy).
No additional watcher installation or production-only security exception is needed.
Stop the dev session before running build/check/browser gates, which also use
Nuxt's generated working directories. Dev mode is local-only, not a deployment.

To verify the shipped, embedded UI or build the standalone executable:

```powershell
pwsh -NoLogo -NoProfile -File tools/dev.ps1 up
pwsh -NoLogo -NoProfile -File tools/dev.ps1 build
```

`up` builds the embedded UI and binary, starts the service, and opens the page.
It has no hot reload. Use `-Port 9000` or `-NoBrowser` when needed; stop with Ctrl+C.
Downloaded releases keep their separate `start-routevane.cmd` launcher.

The binary is written to `.cache/build/`. `build` and `test-browser` also write
the test build the browser suites drive to `.cache/test-build/`; it accepts
documentation-range device addresses, keeps passwords in memory and is never
shipped ([ADR 0052](docs/adr/0052-test-build-for-device-suites.md)).
Runtime state goes to `data/`;
reports and browser binaries go below `.cache/`, and browser test artifacts
below `tmp/`. Preserve runtime data when cleaning generated files.
Plain `go build` does not generate the UI and can produce an API-only binary.

## Before changing code

Read [the repository contract](AGENTS.md), then the relevant
[current requirements](docs/requirements.md),
[architecture](docs/ARCHITECTURE.md), or [UI contract](docs/UI.md).

Work one user-visible slice at a time and preserve unrelated changes. Verify
the rebuilt runtime identity, not a previously running binary.
The complete gate is `tools/dev.ps1 check`; browser-facing changes also require
`tools/dev.ps1 test-browser`. This includes both the embedded-product browser
suite and `npm run test:dev`: real API reads/writes, HMR without losing a draft,
failed Go compilation/recovery, and process cleanup against throwaway data.
On Windows it also packages the desktop shell and runs `test-desktop`'s suite,
since the shell loads the same interface; it needs `setup-desktop`. Elsewhere
the Windows desktop job of CI runs that suite.
Linux CI additionally runs the race detector.
On a disposable Windows account, the optional
`go test -tags routevane_credential_integration ./internal/infrastructure/secretstore`
writes and removes test keys in that account's Credential Manager. The ordinary
gates use isolated credentials. On workstations with Host Runtime installed,
`check` and `test-browser` take a heavy-process lease; a clean clone can run
both commands directly.

The gates validate code and mechanical repository contracts; they do not replace
the file/audience and end-user review required for a prerelease.

## Proposing a change

1. For anything larger than a typo or a one-line fix, open an issue first and
   describe the user-visible outcome you want. Requirements and architecture
   decisions live in `docs/`; a change that contradicts them needs a decision
   record, not a silent workaround.
2. Work on a branch, one user-visible slice per pull request. Keep unrelated
   files untouched.
3. Run `tools/dev.ps1 check`, and `tools/dev.ps1 test-browser` for anything the
   browser can see, before opening the pull request. Add or update the
   end-to-end test that proves the user-visible result.
4. Update the documents that describe what you changed: the user guides for
   behavior, `docs/requirements.md` for a changed contract, an ADR for a
   hard-to-reverse technical choice.
5. Commit subjects follow the [repository Git contract](AGENTS.md#git):
   Conventional Commits with the closed Angular type set and an optional
   lowercase scope. Stage only the paths you own, run the staged publication
   audit, and keep the index empty after committing. Do not add machine
   authorship or vendor trailers.
6. In the pull request, state what changed, why, and which gates you ran.

- [CLI and format details](docs/usage.md)
- [Plugin examples and installation](examples/plugins/README.md)
- [Adding a renderer](docs/adding-a-renderer.md)
- [Release procedure](docs/releasing.md)
- [Security reporting](SECURITY.md)
