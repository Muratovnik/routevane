---
status: adopted
---

# Releasing Routevane

A release is an annotated `vX.Y.Z` tag. A tagless CI run builds and tests the
candidate first; pushing the tag publishes the exact prepared files. Versions follow
[Semantic Versioning](https://semver.org/); while Routevane is `0.y.z` a
breaking change raises the minor and everything else raises the patch.

A version protects four surfaces: the local HTTP API, the catalog format, the
CLI flags, and the layout of the release archive. Package boundaries, the
database schema, and the generated UI internals are not part of it and may
change in any release.

The tagged source is the final release identity. Preparation passes an explicit
`-Version vX.Y.Z` to the build before a tag exists. The candidate manifest binds
that version and every file digest to the source commit; the eventual annotated
tag must point to the same commit and candidate. `routevane version` reports the
embedded version.

## Managed release

The vendored release-kit provides `release next`, `release prepare`, `release plan`,
`release run`, `release resume` and `release verify`. This integration is experimental until a separately approved
new tag completes the whole publication flow. Existing releases without a
coordinator receipt cannot be adopted as unfinished runs or republished.

Prerequisites are a normal full-history checkout (not a linked worktree), GitHub
CLI 2.98.0 or newer, locked developer/browser dependencies, current project hooks
and the maintainer's private owner policy. The active tag workflow must publish
immutable releases with provenance for all five archives, the Windows desktop
installer, its blockmap, `latest.yml` and `SHA256SUMS`.
The host must have a shipped native archive (macOS requires ARM64).
The commands below use `relkit`. For release commands and audits you can also
run the version pinned in `.github/relkit.pin` directly with
`pwsh -NoProfile -File .github/relkit.ps1` or `.github/relkit` on Unix.

Cutting a release (replace `vX.Y.Z` below with an agreed new version; never reuse a
published tag):

1. For the repository's first release, enable **Release immutability** in
   GitHub's repository settings. The workflow refuses to accept a published
   release that GitHub does not report as immutable.
2. Select the version with `relkit release next --bump patch`
   (use `minor` for a breaking change). The number follows the last published
   stable release; a failed tag is reported as an occupied name and does not
   silently advance it. `relkit.toml` binds preparation to the first numbered
   changelog entry. Curate all changes since the published predecessor, including
   any skipped candidates; do not use an unpublished tag as the notes boundary.
3. Render the entry, then curate it by hand — a short Highlights paragraph for
   a minor, and prose for anything breaking. Paste the result into
   `CHANGELOG.md` below `## [Unreleased]` and above the previous release:

   ```powershell
   npx --yes git-cliff@2.13.1 --unreleased --tag vX.Y.Z
   ```

   Validate the edited entry, preserving the generated commit links:

   ```powershell
   New-Item -ItemType Directory -Force tmp | Out-Null
   relkit notes vX.Y.Z --output tmp/release-notes.md
   ```

   A nonzero exit blocks the release. `audit` alone does not check release notes.

4. Commit as `chore(release): vX.Y.Z` after the staged audit. The history audit
   requires a clean worktree, including the curated changelog.
5. Push the reviewed source branch separately when authorized, and wait for the
   `ci.yml` run of that exact commit (its push to `main` or its pull request).
   It runs the same gates on Linux and the Windows desktop in a fraction of a
   candidate run's time; dispatch nothing until it has passed, and fix a red run
   first:

   ```powershell
   gh run list --workflow ci.yml --commit (git rev-parse HEAD) --json databaseId,status,conclusion
   ```

   Then dispatch the release workflow on that branch with the explicit version.
   The workflow must already be present on GitHub's default branch:

   ```powershell
   gh workflow run release.yml --ref BRANCH -f version=vX.Y.Z
   # After the full candidate run finishes:
   relkit release plan vX.Y.Z
   ```

   Inspect the plan: exact commit, published predecessor, notes, assets,
   workflow/jobs and plan SHA-256. Only the new tag is configured
   for push; no branch or other refs are pushed. The tag still exposes every commit
   reachable from it. Local and remote published tags must agree: reconcile drift explicitly,
   never rewrite a tag or guess the predecessor from generator output.
6. After explicit authorization of that exact publication, run:

   ```powershell
   relkit release run vX.Y.Z --publish --prepare --ci-run RUN_ID --plan-hash REVIEWED_SHA256
   ```

   Preparation comes first. It checks the exact commit, all required CI jobs, full
   asset set, checksums, local gates and application smoke, and binds the candidate
   to the reviewed plan. It creates no tag. Failed preparation may retry the same
   version; each attempt keeps its own receipt. One invocation runs the local gates
   and downloads the candidate once. To inspect the candidate before authorization,
   run `relkit release prepare vX.Y.Z --ci-run RUN_ID` instead, review the new hash
   that `release plan` prints and publish without `--prepare --ci-run RUN_ID`; the
   local gates then run again.

   The command runs `tools/dev.ps1 check`, `tools/dev.ps1 test-browser`, worktree
   and history/owner audits and the guard check before creating an annotated tag
   and pushing its exact ref. Existing Git hooks still run. No automatic commit,
   stash, force-push, hook bypass or repository-setting change is performed.

   The tagless workflow runs the canonical, race, browser, history and commit
   gates, builds all archives and the desktop installer, and executes the native
   smoke matrix. The tag workflow retrieves that exact candidate, signs promotion
   provenance for the tag, verifies the candidate's SBOM attestation against the
   same source commit, creates a draft and runs the shared full-draft verifier
   before publication. The branch SBOM retains its original branch provenance.
   CI remains the sole publisher. Candidate artifacts are retained for 14 days;
   prepare and publish while they remain available. Release signatures are still
   checked after publication, when GitHub produces them.
7. The coordinator observes the tag's exact successful workflow run and configured
   jobs, then downloads the exact nine assets. It checks notes, sizes, digests, the
   checksum manifest, immutable-release signatures and provenance bound to the
   same repository, source commit, workflow and CI attempt. It selects this host's
   archive and runs `tools/release_smoke.py` from pinned source: real launcher,
   version, health, embedded UI, catalog, fresh data and process cleanup. CI covers
   the other native platforms.

After an interruption, inspect the diagnostics and continue with
`relkit release resume vX.Y.Z --publish`. Use the same checkout
and release-kit version. Resume reconciles the server first; it does not recreate
releases, repair drafts or rerun CI. A manually reviewed newer CI attempt requires
`--accept-ci-attempt N`. New local edits after the push remain separate and untouched.
Publication may already have succeeded when verification fails; never delete or
overwrite that release as automatic recovery.

Receipts/logs stay in `.git/relkit/releases/vX.Y.Z/`, scratch in `.git/relkit/tmp/`.
Success cleans owned downloads and snapshots; retained unowned files are reported.
Standalone archive smoke uses ignored `tmp/`. No diagnostic or backup may be placed
outside the project without explicit agreement on its exact path. A local rehearsal
is not live publication acceptance and grants no permission to push.

## Changelog contract

`cliff.toml` prepares a draft; `[changelog]` in `relkit.toml` enables release-kit's
`conventional-changelog` validation of the final edited entry. Only the requested
version is checked. Empty `Unreleased` sections and older entries do not block adoption.

Use a version/date heading with a comparison link. The explicitly declared first
version, `0.1.0`, may instead link to its release. Ordinary sections (`Features`,
`Bug Fixes`, `Performance Improvements`, `Reverts`) contain top-level bullets,
each with at least one inline commit link whose short hash matches its target.
Related changes may share a bullet; scope and PR links are optional. Preserve
links when consolidating the generated draft. `Highlights` and `BREAKING CHANGES`
may contain explanatory prose and migration examples without commit links.

`relkit notes` rejects missing, empty, duplicate or malformed entries before
writing anything. Use `--output`, not shell redirection, to preserve an existing
notes file when validation fails. The exported text is not regenerated or
reworded. Review still owns factual completeness and whether each linked commit
belongs to this release; the standalone format check cannot establish either.
The coordinator additionally validates Git boundaries and supplied ordinary change
links, while editorial completeness remains a review responsibility.

If a draft repeats an earlier release or omits the previous version's comparison
link, stop and check the checkout's tags and repository ownership. Render again
from a clean clone owned by the current user if necessary; do not simply change
the heading to make incorrect release boundaries pass validation.

To upgrade the pin and wrappers, run `relkit update --dry-run --json` and review
the release, files and guard digests. Apply the approved plan with
`relkit update --yes --plan-hash HASH`, using the hash from that preview.
For a separately reviewed policy or workflow change, include `--refresh-guard`
in both commands. Run `relkit protect check` and the canonical gate, which tests
the pinned command with the real policy and invalid-note fixtures. To roll back
a committed update, revert its commit and check the guard again. Review and
apply a refresh if the restored files differ from the guard's recorded inputs.

## Verify a download

Verify the checksum using the [installation guide](installation.md#verify-a-download), then
verify the signed source/workflow identity:

   ```powershell
   gh attestation verify .\routevane-vX.Y.Z-windows-amd64.zip --repo Muratovnik/routevane --signer-workflow Muratovnik/routevane/.github/workflows/release.yml
   ```

Confirm `routevane version` reports the selected tag. A successful version
command alone does not establish that the launcher, catalog, UI, or persistence works.

Create/configure a remote only with explicit publication authorization. Never infer
permission to push from a successful local build.


## Local acceptance before publication

Run `tools/dev.ps1 release -Version vX.Y.Z`, substituting the exact agreed
candidate from the changelog entry and reviewed release plan, to build the
archive set from the current source. The version stamped into the binaries must
identify that candidate; do not reuse an older published version as a local
placeholder. This is not a bit-for-bit reproducibility promise. Checksums and
attestations describe the actual published bytes.

The archive verifier checks inventory, licensing, SBOM, checksums and Unix modes.
`tools/release_smoke.py` extracts into fresh task-owned state, starts the shipped
launcher, checks version/health/embedded UI/catalog, and terminates its process
tree. Native CI runs this on every published platform. It does not contact devices.

A prerelease additionally needs the repository-readiness audit: file inventory,
audience paths, current-vs-historical documentation, real example files, isolated
browser/tool caches, data preservation, and external acceptance limits. A green
linter is not a verdict on those properties. Record the exact commit/tree reviewed.

Keep physical-device acceptance, clean OS checks, hosted CI, and publication
separate from local test results. Enabling immutable releases and configuring
repository permissions are external prerequisites, not actions a local gate proves.

### Windows desktop installer

Build the installer with `tools/dev.ps1 installer -Version vX.Y.Z` (substitute
the intended release version). Packaging refuses an installer whose bundled
core does not report that exact version. The executable, its blockmap and
`latest.yml` are staged with `DESKTOP-SHA256SUMS` under `.cache/desktop-release/`.
Building never publishes. The release workflow uploads the three files to the same GitHub
release as the CLI archives and lists them in that release's single
`SHA256SUMS`; `DESKTOP-SHA256SUMS` only carries the bundle between jobs and is
not published. Do not upload just `latest.yml` or reuse metadata from a
different installer.

Before upload, the release workflow runs `tools/installer_smoke.py`: it installs
the built installer silently into a run-owned directory, checks that the bundled
core reports the release version, that the installed marker exists and that the
update feed names `Muratovnik/routevane`, then uninstalls it. The installer
carries the production identity, so the smoke refuses to run where any
Routevane is registered; run it only on a clean machine such as the release
runner.

`tools/dev.ps1 test-update` builds three isolated NSIS fixture versions, each
carrying a core stamped with its own version under `.cache/update-fixture/`, and
exercises manual upgrade, discovery, a rejected corrupt download, retry,
automatic restart, and preserved data. After each install and after the restart
it checks the version the running core reports, finally on the Settings page.
It uses a loopback feed, a unique installer identity and a temporary profile,
and removes that identity's updater download cache afterwards; production
builds always use `Muratovnik/routevane`. Development and unpacked directory
builds do not offer application updates. The installer is currently unsigned; signing is separate
work recorded in [requirements](requirements.md#open-work-and-limits).
