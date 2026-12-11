---
status: adopted
---

# Current product requirements

Audience: contributors deciding what Routevane must preserve. Installation belongs
in the [user guide](../README.md); implementation belongs in
[architecture](ARCHITECTURE.md) and the [UI contract](UI.md).
This document defines the current product contract and separates it from open
work. Technical rationale belongs in the [decisions](adr/README.md).

## Product contract

- Deliver a local Electron desktop application with its Chromium runtime and
  the existing Go core. Retain the independently runnable Go CLI and its embedded
  English/Russian UI/API. No cloud account or external database is required.
- Closing the desktop window hides it to a visible tray icon. Open restores the
  same window and draft; Quit stops its owned Go process and releases its data
  lock. A second launch activates the existing desktop instance. A shell crash
  ends the owned backend's lifetime. Independently started CLI processes are
  never adopted or terminated implicitly.
- Reuse the desktop's saved local port. When it cannot bind, offer explicit
  recovery on a new port with a warning that previously copied subscription
  addresses need updating. Declining preserves the saved address; recovery
  preserves data, bearer tokens and foreign listeners (ADR 0047).
- Source refresh schedules belong to Go and keep running while the desktop is
  in the tray. Application updates belong to packaging, independently of those
  schedules; unattended application replacement is not enabled by this slice.
- The primary interface is a desktop window operated by keyboard and pointer.
  Preserve access in smaller windows and with enlarged content; this does not
  require a separate mobile interface. The [UI contract](UI.md#desktop-layout-and-window-adaptation)
  owns layout and accessibility verification.
- A **rule** is one destination; a **list** holds rules; a **category** groups
  lists; a **profile** composes them and publishes in one or more **formats**.
  A **connection** is one registered access — an address, an account, an
  interface and, if the operator saves one, a credential — that can deliver a
  format's file.
  The interface, the HTTP API, the catalog, the transfer format and the stored
  schema all use rule, list, category and profile (ADR 0039). Format and
  connection are interface words for what those surfaces call an output and a
  device; the interface keeps one word per object and the wire keeps its
  identifiers (ADR 0041).
- A connection can hold a saved password or a Keenetic-issued access token.
  The operator can supply either for one send or explicitly save it in the
  operating system's credential store. The registry records the saved type.
  A one-time credential overrides the saved one for that attempt. Automatic
  delivery requires separate consent and a saved credential when the deployer
  needs one. Turning off automatic delivery keeps the credential. Removing it,
  changing the destination address, account or interface, or forgetting the
  connection clears automatic consent. Configuration transfer omits both
  secret types. See [ADR 0050](adr/0050-saved-connection-credential.md) and
  [ADR 0063](adr/0063-keenetic-issued-access-tokens.md).
- Prefer safe domain-capable rules when the target supports them. DNS evidence
  never justifies WHOIS/RDAP/ASN expansion. Observation validity and policy
  acceptance are separate; decisions are deterministic and reason-coded.
- Keep published plans and files immutable, validate before publication, and
  preserve the previous verified file when rebuilding fails.
- Separate global library editing from per-profile selection. Permit library
  removal only when stored profiles are not broken. A profile leaves the shelf by
  archival; only an archived profile can then be deleted, and a format can be
  removed from a profile on the shelf. Deletion and removal withdraw the
  subscription links and hide the object from every read, while published
  history stays immutable (ADR 0051). Delivered router state is left in place
  unless the operator asks to remove it; then the ownership ledgers decide what
  is removed, every router is cleaned through the send lifecycle before anything
  is retired, and a failure retires nothing (ADR 0060).
- Keep one configurable default list priority in the library. Before an operator
  saves an order, group lists by category, with uncategorized lists last. This
  initializes a new profile or forecast only when that request supplies no order; every profile
  then stores its own snapshot, and later library reordering does not rewrite
  existing profiles. Equal destinations belong to the first list in that profile;
  a lower-priority rule wholly covered by a higher list is omitted, while a
  broader lower-priority rule stays when it contributes unique addresses.
  Category references remain live and append newly resolved lists after the
  stored profile order.
- Show secrets only at their deliberate point of use. Subscription issuance
  follows first publication; stored hashes cannot recover the original token.
  Reissuing a link revokes the previous token and shows the new link once.
- Device changes require explicit authority, a compatible target, verified
  backup, bounded application, read-back, and recovery after failure. Keenetic
  static-route deletion additionally requires persisted exact ownership; shared,
  pre-existing, and unrelated same-interface routes are preserved. Descriptions
  are verified exactly only for profiles that ownership says Routevane created.
  Scheduled delivery additionally needs an exact output/device binding and consent.
- Operator-installed plugins use the same validated publication/observation
  boundaries. Checksums and resource limits do not imply a hostile-code sandbox.
- Keep addresses, provenance, and reasons available through deliberate inspection;
  ordinary setup must not require network expertise.

## Compatibility

Since `0.2.0`, the CLI, API, interface, catalog and database use `list` for a
collection of rules and `profile` for a composition that publishes them.
The CLI accepts `--list` and `--list-id` and logs the `list` field. A target's
renderer profile is a format, identified by `format_key`. For one minor
version the readers accept retired catalog keys, transfer field names and the
stored removal kind. A file naming the same field under both names is
refused. The routing plan JSON, semantic plan hash and plugin protocol keep
their separately versioned names; changing them would also change existing
plan identities. See [ADR 0039](adr/0039-one-product-vocabulary-across-binary-api-and-storage.md).

## Acceptance map

| Requirement | Executable evidence |
| --- | --- |
| Deterministic policy and expiration | `internal/planner/*_test.go`; `cmd/routevane/observation_expiry_e2e_test.go` |
| Multi-format publication and previous-valid continuity | `cmd/routevane/every_format_e2e_test.go`; `cmd/routevane/two_formats_outage_e2e_test.go` |
| Library ownership and profile preservation | `cmd/routevane/library_removal_e2e_test.go`; `cmd/routevane/profile_archive_e2e_test.go` |
| Profile and format retirement, link reissue | `cmd/routevane/profile_retirement_e2e_test.go` |
| Removing what a retired format delivered | `cmd/routevane/device_cleanup_e2e_test.go` |
| Discovery and learning boundaries | `cmd/routevane/list_from_url_e2e_test.go`; `cmd/routevane/learning_session_e2e_test.go` |
| Explicit device delivery | `cmd/routevane/device_deploy_e2e_test.go`; `cmd/routevane/scheduled_delivery_e2e_test.go`; `cmd/routevane/saved_credential_e2e_test.go` |
| Keenetic-issued access tokens | `web/tests/e2e/keenetic-token.spec.ts` covers masked input, rejection and saved state in both languages; `TestKeeneticTokenUsesOnlyTheTokenHeaderAndCanBeRevoked` in `cmd/routevane/credential_check_e2e_test.go` checks requests against a router double |
| Real plugin examples | `cmd/routevane/external_plugin_e2e_test.go` consumes their shipped manifests |
| Custom lists from manual domains, addresses, prefixes and source files | `cmd/routevane/custom_list_e2e_test.go` covers mixed entries, limits, and FQDN sharding; the library creation flow is in `web/tests/e2e/lists-library.spec.ts` |
| Comparing Keenetic routes and FQDN groups, per-list tunnel blocking | `cmd/routevane/device_deploy_e2e_test.go` and `cmd/routevane/fqdn_deploy_e2e_test.go` exercise router doubles; the physical-device limit below applies |
| Keyboard, localization, and browser flows | `web/tests/e2e/` against the test build (ADR 0052); it is not the release binary and proves no release device policy, credential store or device contact |
| Desktop lifetime, isolation, persistence and tray behavior | `tools/dev.ps1 test-desktop` against the native package; `cmd/routevane/desktop_test.go` |
| Windows application updates | `tools/dev.ps1 test-update`: manual installer replacement and explicit download/install/restart preserve profiles and preferences; corrupt downloads cannot install |
| New-user installation | Native release jobs start the packaged launcher with fresh data and check version, health, and UI |
| Documentation and file ownership | Structural validator plus the prerelease file/audience audit; tests alone do not establish clarity |

These are acceptance entry points, not a substitute for reading an actual run's
results. Device doubles and parser tests do not prove physical-device acceptance.

## Open work and limits

- Signed desktop installers and a separately managed background service are not
  yet delivered. The CLI remains separately distributable. Native desktop
  acceptance is recorded per OS; Windows evidence does not establish macOS/Linux
  tray or installer behavior.

- The operating-system credential store is currently implemented only on
  Windows. Saving a router credential, and so automatic delivery to a router that
  requires one, is unavailable in the Linux/macOS CLI. Manual delivery with a
  credential supplied for each send and automatic delivery to a credential-free
  local sing-box remain available.
- Physical Keenetic, OpenWrt, MikroTik, and Amnezia acceptance, including device
  interruption/recovery where relevant, remains unverified. Local sing-box
  delivery proves file validity, not live runtime reload.
- Subscription fetch observation, interface choices returned by device probe,
  and a user-facing build-history browser remain unimplemented.
- Per-profile exclusion of individual observed values is not implemented; profile
  composition includes or excludes whole lists (ADR 0029).
- Scaling changes are conditional on measured workload.
  PostgreSQL, separate workers, and telemetry infrastructure are not planned
  merely to complete a checklist.
- A local clean clone is not proof of a clean OS or hosted publication. Report
  tool/browser caches, OS matrix, remote publication, and hardware evidence separately.
