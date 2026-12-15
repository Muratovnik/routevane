---
status: adopted
---

# Advanced usage

Audience: operators using the CLI, manual imports, or discovery. Start with the
[quick start](../README.md#download-and-start).

Run commands from an extracted release folder. `./routevane` resolves the
binary (use `./routevane.exe` explicitly on Windows if needed). Contributors
can first build using [CONTRIBUTING](../CONTRIBUTING.md) and substitute the
`.cache/build/` binary. Catalog and data paths are relative to the working directory.
The learning-scenario example is a [separate downloadable file](examples/learning-scenario.yaml),
not part of the runtime archive; save it and pass its actual local path.

## Supported outputs

These formats are built in. Rendering and validation are covered by repository
tests; that does not establish acceptance on a physical device or running client.

| Output | Use and acceptance limit |
| --- | --- |
| Keenetic IPv4 routes | BAT import or device delivery; protocol tests, no physical-router acceptance |
| Keenetic FQDN groups | KeeneticOS 5.0+ CLI import or delivery; protocol tests, no physical-router acceptance |
| sing-box source rule set | JSON file or atomic local-file delivery; live runtime reload is unverified |
| OpenWrt dnsmasq nftset | Manual installation; physical firewall integration is unverified |
| MikroTik address lists | Manual script import; device execution and interruption recovery are unverified |
| AmneziaVPN split-tunnel list | JSON import; client import acceptance is unverified |

Raw JSON is a diagnostic format. The sections below describe format prerequisites,
manual imports, and delivery behavior.

## CLI basics

Preview routing rules without publishing an artifact:

```powershell
./routevane preview --list example --target raw-json
```

The command performs a live, deadline-bounded DNS lookup. Its output is stable
for the same normalized observations and explicit cutoff; live DNS answers and
the wall-clock cutoff can naturally change between invocations.

Refresh, build, and inspect from the CLI:

```powershell
./routevane refresh --list example
./routevane build --target raw-json --list example
./routevane doctor
```

A list may also declare an official network feed:

```yaml
sources:
  - id: official-feed
    type: http
    component: web
    config:
      url: https://feeds.example.com/ranges.json
      format: json
```

`format: text` reads one address or CIDR per line and ignores `#`/`;` comments.
`format: json` accepts a bare array of strings or an object whose `prefixes`
list holds strings or objects carrying `ip_prefix`, `ipv6_prefix`, `prefix`,
`cidr`, or `ip`. Only HTTPS is accepted; the destination address, every redirect
hop, the response size, the entry count, and the deadline are bounded, and an
entry that does not normalize is skipped rather than recorded. A prefix from a
published operator feed is accepted; an observed or inferred prefix stays
quarantined. A feed declared `class: community` attributes networks to a service
without owning them, so its prefixes wider than `/16` (IPv4) or `/32` (IPv6) are
refused as `prefix_too_wide`
([ADR 0056](adr/0056-community-prefixes-have-a-narrower-width.md)). A source that fails while its previous success is still inside the
grace window keeps the rules from that last successful read with a
`source_degraded` warning instead of dropping them; a value that read no longer
listed is not brought back. The policy is recorded in
[`docs/adr/0006-official-feeds-and-source-grace.md`](adr/0006-official-feeds-and-source-grace.md).

`refresh` loads all direct `catalog/builtin/*.yaml` and
`catalog/local/*.yaml` files as one bounded snapshot before opening the database
or resolving DNS. `build` prints the absolute path of an unpublished artifact
under `data/artifacts/raw-json/<list>/` only after in-memory rendering,
validation, file sync, and an atomic no-replace commit. `doctor` is read-only:
it never creates, migrates, repairs, or checkpoints the database.

The in-process fixed-delay scheduler owns an OS advisory lock and runs one
refresh/build pair at a time:

```powershell
./routevane run --target raw-json --list example --interval 30m
```

Use `--catalog-dir` and `--data-dir` on `refresh`, `build`, `doctor`, and `run`
to select alternate roots. File and directory modes are restricted where POSIX permissions apply;
Windows `chmod` is not presented as an ACL isolation boundary.

### Curated domain feeds

Shipped lists declare third-party curation as `community`, not as the vendor's
official publication. `format: domain-list` collects v2fly domain names,
including names prefixed with `full:`, and Routevane uses them as suffix rules
(the named host **and its subdomains**). This is destination discovery, not an
exact translation of the upstream ruleset. Patterns and remote includes are
not expanded. Refresh reports `skipped_entries`; the list card shows the count
after reading a source that contained unsupported or invalid entries.

GitHub Copilot is separate from GitHub. Its upstream feed includes two
telemetry hosts tagged `@ads`; Routevane retains those destinations and does not
interpret that tag as a filtering policy. Twitch imports only the named CDN
hosts, not the whole `cloudfront.net` domain or provider networks. Kinopub
imports supported names only: its regular-expression entry is skipped, so the
list does not claim to cover every dynamically named CDN host. See
[the catalogue policy](adr/0015-external-lists-as-catalog-material.md).

## Manual Keenetic file build and import

Refresh every list whose current observations should enter the file, then
build the selected set. `--list` is repeatable and is sorted and deduplicated
before one all-or-nothing build:

```powershell
./routevane refresh --list youtube
./routevane refresh --list discord
./routevane build --target keenetic --list youtube --list discord --output ./data/artifacts
```

The build prints exactly one absolute `.bat` path after validation. An explicit
output directory must resolve inside `--data-dir`; omitting `--output` uses
`data/artifacts`. Unsupported domain or IPv6 candidates produce a structured
`partial_coverage` warning only when every required component still has a safe
IPv4 rule. Missing required coverage or more than 1024 unique projected BAT
route lines creates no file.

Before importing the file:

1. Confirm the router runs KeeneticOS 5.0.4 or later.
2. Make a router configuration backup and keep independent recovery access.
3. Schedule a maintenance window; the documented importer is treated as
   additive and its transactional/rollback behavior is unknown.
4. Inspect the BAT file and note its route-line count.
5. Open **Routing → User-Defined Routes → Upload**, select the file, and choose
   the intended existing VPN or WAN interface.
6. After import, verify the route count and test that representative list
   destinations use the intended route while recovery access still works.

This manual file-build workflow does not connect to the router, probe its version or
interface, apply the file, verify traffic, create a backup, or roll back. Hardware
acceptance is **unverified**. The exact mechanism and official documentation are
recorded in
[`docs/adr/0003-keenetic-ipv4-route-bat.md`](adr/0003-keenetic-ipv4-route-bat.md).

## OpenWrt dnsmasq nftset fragment

The `openwrt` target builds a dnsmasq configuration fragment instead of a list
of addresses. The device resolves each listed domain itself and adds the answers
to an nftables set, so the routing decision follows the list as its addresses
change:

```powershell
./routevane refresh --list youtube
./routevane build --target openwrt --list youtube --output ./data/artifacts
```

The fragment carries suffix matches only. An exact domain is refused rather than
approximated, because the dnsmasq option matches every name under a domain.

On the router, once:

```sh
nft add set inet fw4 routevane4 '{ type ipv4_addr; flags interval; }'
nft add set inet fw4 routevane6 '{ type ipv6_addr; flags interval; }'
```

Add firewall rules that route members of those two sets through the intended
interface, then copy the fragment into `/etc/dnsmasq.d/` and restart dnsmasq.
Existing entries stay in a set until it is flushed, so flush both sets when a
list is removed from the profile.

Hardware acceptance on a physical OpenWrt device is **unverified** in this
repository; the option syntax follows the dnsmasq manual.

## MikroTik RouterOS address lists

The `mikrotik` target builds a RouterOS script that populates two firewall
address lists:

```powershell
./routevane build --target mikrotik --list youtube --output ./data/artifacts
```

Unlike the Keenetic import, the script is replacing: each section removes the
entries Routevane owns before adding the current ones, so importing a newer
artifact converges rather than accumulating. RouterOS resolves a DNS name in an
address-list entry itself, so an exact domain is carried as a name; a suffix is
refused because an address-list entry is one name, not a match pattern.

On the router:

1. Upload the file and run `/import file-name=<file>`.
2. Match `routevane4` and `routevane6` in the routing or mangle rule that
   selects the intended interface.

The script clears only the two lists it owns. Do not rename them to a list the
router maintains by hand. Hardware acceptance on a physical RouterOS device is
**unverified** in this repository; the address-list syntax follows the RouterOS
documentation.

## AmneziaVPN split-tunnel site list

The `amnezia` target builds the site list the AmneziaVPN client imports:

```powershell
./routevane build --target amnezia --list youtube --output ./data/artifacts
```

In the client, open split tunnelling, use the menu to import the file, and choose
whether it replaces the existing site list or is added to it.

Every entry carries an empty address list on purpose: the client routes a prefix
entry directly and resolves a name entry when the tunnel comes up, so the file
never freezes the addresses observed at build time. IPv6 and suffix rules are
refused because the client would store such an entry without routing it.

Acceptance against the client itself is **unverified** in this repository; the
schema follows the client's own importer.

## Local subscription service

The release launcher starts the service for you. To run the binary directly
(the bind address is fixed to IPv4 loopback):

```powershell
./routevane serve --port 8765 --catalog-dir ./catalog --data-dir ./data --open-browser
```

The command prints its server-owned origin, normally `http://127.0.0.1:8765`.
The embedded UI opens after it is ready; omit `--open-browser` to open it manually.
Create a profile, choose its lists and formats, then refresh and build it.
The UI uses relative `/v1` requests. Mutating requests must use exact
`Content-Type: application/json` and `X-Routevane-Request: 1`; build never
performs an implicit network refresh.

Adding a format does not create a subscription. Its first successful build
returns the subscription URL once; a failed initial build records its bounded
reason and can be retried without losing a secret. Treat the URL as a bearer
secret: Routevane stores only a token ID and hash and cannot display it again.
The UI keeps it only in component memory, masks it until explicit reveal or
copy, and intentionally loses it on reload; it never writes it to profile state,
browser storage, cookies, caches, or diagnostics. Artifact download uses the
token-free artifact ID endpoint. The URL serves independently verified bytes with
strong SHA-256 ETag and immutable Last-Modified metadata. If the latest file is
missing or damaged, the independently verified previous artifact is served with
`X-Routevane-Fallback: previous`; if neither verifies, the service returns 503.

A leaked or unwanted link can be replaced. `POST /v1/outputs/{id}/subscription/reissue`
with the body `{}` revokes the current token and returns the new URL once in
`subscription_url`; the previous URL then answers `410 Gone`. Removing a format
(`POST /v1/outputs/{id}/remove`) and deleting an archived profile
(`POST /v1/profiles/{id}/delete`) revoke their links the same way and hide them
from every read and timer, while their published files stay on disk. Deletion
cannot be undone.

With the body `{}`, neither action changes a router: routes and groups a removed
format already delivered keep working until you remove them on the device, and
Routevane keeps its record that they are its own
([ADR 0051](adr/0051-profile-and-format-retirement-and-subscription-reissue.md)).
To remove them too, send `{"remove_from_devices": true}`. Routevane then removes
from each router only what the format delivered there: its FQDN groups with their
routes, and its static routes except those another format still uses or that were
on the router before Routevane. It signs in through the saved connection for that
router, so each such connection needs a saved password.
`GET /v1/outputs/{id}/device-objects` and `GET /v1/profiles/{id}/device-objects`
list what was delivered where, through which connection, and whether it can be
removed, without contacting a router. Every router is checked before any is
changed; each removal makes a configuration backup first, reads the router back
and restores the backup if the result does not match. The format or profile is
removed only after every router was cleaned. Otherwise nothing is removed and the
answer names the router, the step and the reason, such as
`device_cleanup_unavailable` for a connection without a saved password,
`device_auth_rejected` or `verify_failed`
([ADR 0060](adr/0060-retiring-a-format-can-remove-what-it-delivered.md)).

The root document and SPA deep links return no-store HTML. Hashed `/_nuxt/`
assets are immutable, unknown API and asset paths remain 404, and the UI carries
a strict self-only CSP. The response also includes `X-Routevane-UI-Digest` for
the embedded asset set. There is no Node/Nitro runtime, proxy, CORS layer, or
external UI asset at product runtime. The embedding and CSP decision is recorded
in [`docs/adr/0005-embedded-generated-ui.md`](adr/0005-embedded-generated-ui.md).

`serve`, `run`, and writing one-shot commands share exclusive ownership of the
data root. `refresh`, `build`, and confirmed `deploy`, `discover`, and `learn`
refuse to run while another writer owns it. Preview and commands awaiting
confirmation remain available. CLI signals cancel the operation; the process
keeps the data lock until device rollback or browser cleanup has finished.
The product remains loopback-only and does not add remote authentication, channels,
or artifact garbage collection. The storage and security decision is recorded in
[`docs/adr/0004-immutable-local-publication.md`](adr/0004-immutable-local-publication.md),
and the first-success subscription lifecycle in
[`docs/adr/0023-subscriptions-begin-with-a-successful-publication.md`](adr/0023-subscriptions-begin-with-a-successful-publication.md).

The format selector lists the formats available in this installation. The same
list selection can be published for each of them: Keenetic receives the IPv4
route dialect, and `singbox` receives a sing-box source rule-set document that
carries the domain suffixes the router format has to drop. Each artifact is
validated by its own independent parser before publication, and the download
name and content type come from the renderer descriptor rather than a constant.
Adding a format is documented in
[`docs/adding-a-renderer.md`](adding-a-renderer.md).

Open **Diagnostics** in the profile to inspect the rules for a published format.
**Problems** lists inputs the planner could not parse or the format cannot
carry. **Planner decisions** explains duplicates, priority overlaps and
operator exclusions. A rule covered by another list can already be in the file
under the higher-priority list.

Public/LAN access and separate workers remain outside this local release. Device
deployment, browser discovery, and the external renderer/source plugin path are
included and keep their own bounded safety boundaries.

## Creating a custom list from text, files and links

In **Lists**, choose **New list** and give it a name. Paste one destination per
line or select text files containing domains, IP addresses or CIDR prefixes.
Together these manual inputs can hold 1,024 distinct entries. For example,
`example.org` includes its subdomains. A manually declared address or network
is retained even if the list also contains domains, subject to the format's
address-family and routing safety limits.

Add public HTTPS file links on separate lines. The GitHub file view
(`github.com/OWNER/REPOSITORY/blob/REVISION/PATH`) and its raw URL name the same
source. **Add a suggested source** offers individual files for OpenAI, Google AI
and Discord. For a known GitHub folder, select one of the suggested files.
Routevane never imports an entire repository or follows nested includes.
A list can have eight links and the installation can have 64 in total.

Choose **Check sources** and review the distinct entries, duplicates, skipped
lines and rejected networks. On a partial failure, fix the link and retry.
Routevane keeps the successful checks. **Save a one-time copy** folds the
checked entries into the 1,024-entry manual limit and discards the links.
Otherwise, refreshes read the links again. A preview counts entries before
format selection. For instance, a Keenetic BAT file can contain at most
1,024 distinct IPv4 routes. Separate large IP feeds from domain lists so
you can review each format's coverage before publishing.

On the saved list card, choose **Create a profile with this list**. The list
is preselected. Add other lists and choose the format. You can also edit an
existing profile's contents. Refresh sources, review the built file and check
the proposed changes before sending through the chosen connection.
A failed build leaves
the previous published file available. Configuration transfer carries the
manual entries. Re-enter the source URLs on the destination because the export
omits all operator-added source addresses.

## Ordering lists and resolving overlaps

The order of selected lists decides which list owns a shared destination. In a
profile, use the row handles or keyboard controls in the composition table
to move the higher-priority list above the other. Saving the profile stores
that order and rebuilds its formats. Reordering the default
priority in **Lists** affects the initial order of new profiles and forecasts only;
it does not change profiles that already exist.

If two selected lists contain the same destination, Routevane keeps it under the
higher list. If a lower list's narrower rule is wholly covered by a higher list,
the lower rule is omitted. A broader lower-priority network is kept whenever it
still contributes addresses that the higher list does not cover, so changing
priority never silently reduces the requested routing union. A list newly added
through a live category is placed after the profile's saved order.

Selected table rows use intersection tags to name every other selected list they
overlap. Use those tags to decide which list should move higher; you do not need
to edit hundreds of individual destinations. The tag summary is complete even
when Diagnostics shows only the first 100 detailed overlap records.
See [ADR 0036](adr/0036-route-local-list-priority.md) for the ownership rules.

## Keeping addresses beside domains

A format that can carry domain names routes by name: when a list's domains already
cover a service, Routevane leaves out that list's addresses and third-party
networks, because the router resolves the names itself and the addresses would
spend the rule limit twice. Diagnostics shows them as excluded with the reason
`not_required_for_domain_capable_target`. A network that the service's operator
publishes itself stays in either case.

A name rule matches only when the router sees the DNS lookup. If some traffic
reaches the service by an address without one, for example a client that uses a
cached or fixed address, turn on **Keep addresses beside domains** for that
format: in the profile's **Publishing** tab, open the format's menu and choose
**Format settings…**. The switch is off by default, belongs to that one format of
that one profile, and is offered for Keenetic (domain-based), MikroTik, sing-box
and AmneziaVPN, the formats that take both domains and addresses. OpenWrt and
Keenetic BAT carry only one kind and have no switch.

Kept addresses go through the same checks as any other: special-use addresses
and prefixes that are too wide are still refused, and a prefix from a
community-declared feed is still held to `/16` (IPv4) or `/32` (IPv6). The format
holds more rules than before, so it can reach its rule limit sooner; the build
for that format then fails like any over-limit build, and its previous file stays
in place. The setting applies at the next build: save it, then build the format
again. A file already published does not change until then. See
[ADR 0057](adr/0057-keep-addresses-beside-domains.md).

## Moving configuration to another computer

Open **Settings → Configuration transfer** on the source computer and download
the JSON file. On a fresh Routevane installation, select that file, review the
preview, and apply it. The destination must be empty; transfer does not merge
with an installation that already has profiles, connections, or custom lists.

A transfer file can contain at most 200 profiles, including archived profiles,
200 connections and 800 formats across all profiles. Larger local collections
cannot be transferred in one such file. Export explains which limit was
exceeded and leaves the saved configuration intact. These limits also apply
to `config-transfer-v1.5`.

The transfer file (up to 96 MiB) contains the global refresh setting, the
library's default list priority, custom lists and categories, catalog-source
on/off choices, per-destination source corrections, profiles with their own
priority, non-secret connection details, and the connections selected for each format. It does not contain
router credentials, bearer subscription tokens, operator-added HTTP source addresses,
published artifacts, observations, history, backups, logs, or browser
preferences. A preview warning tells you when custom sources were omitted; add
them again after transfer. Local catalog discoveries are also excluded because
another installation may not have the same files.

Profiles keep their category selections even if a category is currently empty.
Priorities, exclusions, and domain edits for lists that temporarily left a
category are preserved while those lists remain in the library. Preferences for
deleted lists are omitted. An empty profile needs lists added back before it
can publish a file.

Most transfers use `config-transfer-v1.4`. A transfer uses `config-transfer-v1.5`
when it contains more than 16,384 combined category memberships and manual
destination corrections, more than 64 disabled catalog sources in one list
or 2,048 across the library, more than 1,024 retained removals, or a full domain
override that needs the newer storage format. Profiles with sparse priorities
or preferences retained after category changes also require v1.5, so an older
importer cannot change their future ordering. Update the destination application
before importing such a file; older versions reject it instead of losing choices.
The library allows up to 16,384 membership rows and 16,384 destination
corrections independently, with 2,048 corrections per list. An edit exceeding
a limit is refused as a whole and leaves the saved choices unchanged.
Before upgrading, stop Routevane and [back up the data directory](installation.md#update-and-back-up).
The updated application uses database schema 26. Returning to 0.4.4 requires
that backup and the previous executable with its matching catalog.
If export reports a missing source after a catalog change, use the matching
catalog and retry. The saved source choices remain intact.

After import, publish each format to create a new artifact and subscription.
Imported connections start with no saved password and automatic delivery off. Set up
[delivery](#applying-an-artifact-to-a-device) again where wanted: saving a router
password requires Windows and a newly entered password; local sing-box delivery
requires no password. On Linux or macOS, enter the router password for each
manual send instead. Preview and apply
validate the same file digest; editing or replacing the file requires a new
preview. A file exported by an earlier version still imports: the fields ADR 0039
renamed are read under their retired names for one minor version. A file
naming one field under both names is refused rather than reconciled.
This is a portable settings transfer, not a database backup. See
[`ADR 0033`](adr/0033-portable-configuration-transfers.md).

## Adding a list by URL

```powershell
./routevane discover --url shop.example.co.uk
```

The first call performs no browser load. It prints the canonical HTTPS URL, the
registrable domain the Public Suffix List derived, and the local list identity
it would create. Repeat the call with `--confirm` to run exactly that URL:

```powershell
./routevane discover --url shop.example.co.uk --confirm --list-id shop --title Shop --browser "C:/Program Files/Google/Chrome/Application/chrome.exe"
```

One managed page load runs in an isolated temporary profile that is removed on
success, failure, and cancellation. Every request passes through an in-process
proxy that refuses this machine and its local network, and requests, hosts,
bytes, and time are bounded. Hosts under the entered site's registrable domain
are configured for observation; every other host is reported as a candidate and
never activated. The draft is written to `catalog/local/<id>.yaml`, contains
domains only, and never replaces an existing definition. Observed addresses stay
in the local database. The boundary is recorded in
[`docs/adr/0007-browser-discovery-boundary.md`](adr/0007-browser-discovery-boundary.md).

Discovery needs a Chromium-family browser you already own; replace the example
Windows path with its actual executable on your OS. `--browser PATH` or
`ROUTEVANE_BROWSER` names it; a relative path or bare name is resolved against
the current directory, and nothing is taken from the search path. Node.js and
Playwright are not runtime requirements.

## Learning a list from an exploration

One page load misses everything behind a sign-in or a play button. A learning
session replays a described exploration and attributes what it sees to the action
that reached it:

```powershell
./routevane learn --scenario learning-scenario.yaml
./routevane learn --scenario learning-scenario.yaml --confirm --browser "C:/Program Files/Google/Chrome/Application/chrome.exe"
```

A captured archive can be imported instead of driving a browser:

```powershell
./routevane learn --har session.har --url app.example.co.uk --confirm
```

Both paths produce the same evidence and the same deterministic decisions. A
same-site host attributed to a required component that was exercised is
activated. Telemetry and advertising are recorded and never activated. A
component no step exercised contributes nothing, and every host outside the
registrable domain stays a dependency. The learned definition carries one
component per exercised area, session provenance is stored as `loaded_by`,
`redirects_to`, and `observed_in_session` relations that never influence routing,
and the readable evidence document is written under the data root.

## Applying an artifact to a device

The local screen can do this for you — see the [user guide](../README.md). If its
delivery response is lost, **Outcome unknown** offers **Check result** for the
same attempt. It does not send the file again. A completed result survives a
service restart; if the service crashed before recording the result, the outcome
stays unknown and the device must be inspected before another delivery.

The command-line equivalent below reads the password from an environment variable
instead of a form.

Automatic deployment is opt-in and never needed: the manual download continues to
work unchanged. When you do want it, the device password comes from an
environment variable rather than a flag:

```powershell
./routevane deploy --artifact ID --target keenetic --device http://192.168.1.1 --user admin --interface Wireguard0
$env:ROUTEVANE_DEVICE_PASSWORD = Read-Host -AsSecureString | ConvertFrom-SecureString -AsPlainText
./routevane deploy --artifact ID --target keenetic --device http://192.168.1.1 --user admin --interface Wireguard0 --confirm
```

The first call changes nothing. A confirmed deployment probes the firmware,
refuses an incompatible one before touching the device, stores and verifies a
configuration backup, reconciles the artifact's exact persisted route claims on
the named interface, reads the device's route table back, and rolls back from
that backup if deployment or verification fails. Routes Routevane did not create
are preserved even on the same interface. A pre-existing desired route remains
foreign, shared prefixes remain until their last output claim leaves, and a
repeated deployment changes nothing. Missing ownership history is additive and
never guesses from interface membership. Every step is recorded with its outcome
and duration; no credential appears in the record. See
[`ADR 0032`](adr/0032-persist-exact-keenetic-static-route-ownership.md).

On KeeneticOS 5.2 or later you can create an API access token under **Users and
access** on the router. Enter an HTTPS router address to encrypt the token in
transit. Select **Use an access token** and paste it for a single send, or
choose **Save token** under **Connections** on Windows. The CLI accepts the
token in `ROUTEVANE_DEVICE_TOKEN`; set only one of the two credential variables.
An expired or revoked token stops delivery. You can remove a saved token from
Routevane and revoke it on the router. See [ADR 0063](adr/0063-keenetic-issued-access-tokens.md).

For password authentication, Routevane signs in the way the router's own web interface does. KeeneticOS 5.2
offers a newer login and can refuse the older one for an account; Routevane uses
the newer login whenever the router offers it and the older one on earlier
firmware. A password the router refuses is not retried with the other login. See
[`ADR 0058`](adr/0058-keeneticos-5-2-login.md).

For a route Routevane creates, Keenetic's **Description** shows its provenance as
`(category/list)`. An uncategorized list uses `(Без категории/list)`. When a
prefix comes from several lists, the lexicographically first label is followed
by `+N`; the complete label set remains in the plan snapshot. Routevane reads
this value back and rolls back if Keenetic omits or changes it. A pre-existing same-prefix
route and its description remain untouched. Downloaded BAT files deliberately
stay unchanged; this description applies to automatic RCI delivery. See
[`ADR 0034`](adr/0034-keenetic-route-descriptions-from-plan-provenance.md).

Keenetic rollback uploads the complete captured configuration, not a scoped
route delta. Avoid concurrent router changes during delivery: unrelated changes
made after the backup may also be undone. Recovery succeeds only after saving
and reading back the restored configuration; a failed save or mismatch reports
`rollback_failed`. Physical recovery remains unverified.
Use an interface ID such as `Wireguard0`. In the settings for a Keenetic DNS
format, select the lists whose traffic should be blocked if the tunnel goes
down. Send the format to apply the choice to all groups for those lists. The
route carries `auto reject` when blocking is enabled and `auto` when it is off.
Each send reads the applied flag back from the router. An unexpected exclusive route
without matching creation and policy evidence, or an ambiguous attachment,
stops delivery. The choice and its verification are described in
[ADR 0061](adr/0061-keenetic-fqdn-list-route-policy.md).

Keenetic DNS groups belong to an exact output and device endpoint. New builds
name groups `<prefix>-<list>-<output code>-s<shard>`, for example
`routevane-chatgpt-db8428-s1`: the list ID, then six hex characters that tell
apart two outputs sending the same list to one router. A list ID too long for the
64-byte name is shortened and ends with a hash. Set the output's optional
FQDN group prefix (default `routevane`): at most 24 lowercase ASCII letters,
digits or hyphens, beginning with a letter and ending without a hyphen. Save it,
then build again. Existing published files remain unchanged. The send preview
reads the router without changing it and lists exact commands, including cleanup
of that output's recorded old names after a prefix change. Groups an output sent
under the earlier hashed names, such as
`routevane-db842808ecae-60965168ce762e94-s1`, are replaced the same way on its
next build and send; see [ADR 0049](adr/0049-readable-fqdn-group-names.md).

A prefix never proves ownership. Unowned groups, including old `routevane-*`
names and groups from another output, are preserved. If a desired name already
exists without creation evidence, delivery stops with `fqdn_ownership_conflict`:
review and migrate that group manually on the router, then retry. Losing or
retiring the local ledger does not authorize automatic adoption. Interruption
before the ownership commit can require the same manual review. See
[ADR 0040](adr/0040-exact-fqdn-output-ownership.md).

### Comparing a Keenetic router before taking over a manual rule

Open **Send** for the format, choose the saved connection and select **Compare
with router**. Routevane reads the router and the last published file. For a
manual FQDN group, compare coverage on the router now with coverage after
sending the file. The first count uses this format's groups observed on the
manual group's interface. The second uses the file for the selected connection
and interface. A parent domain covers its subdomains, and a network can cover a
more specific prefix. Inspect the uncovered entries before changing a group.

**Copy to a custom list** is available for groups with 1–1,024 entries, no
exclusions and a single, unambiguous `auto` route on the selected interface
without a gateway. The list takes its title from the group description or, if
empty, the group name. Routevane creates the list, adds it to the current
profile and copies the group's tunnel-blocking setting (`reject`) for this
format in one operation. Build and send the profile, then compare again. The
original group stays on the router. Keenetic DNS splits a published list into
groups of up to 300 entries; 1,024 distinct publishable entries can produce
four groups.

For static IPv4 routes, the comparison shows which manual prefixes on the
selected interface are covered by the published file. A removal command is
available only for an unambiguous direct route with an exact prefix match.
A published `/24` covers an address inside it, but removing a manual `/32`
could send that address through another interface with a competing `/28`.
Review and run an offered command yourself on the router. Then preview and
send the format again so Routevane can create and record its own route.

For a manual send, open **Send** and choose a compatible saved
connection. The format's saved connection is selected initially. You can choose another connection for this send without
changing the format's saved connection or automatic-delivery setting. The manual-entry
option remains available for a destination you do not want to save. Review the
selected address and preview before applying; changing the destination requires
a new preview. A saved router password is used for a send whether or not that
connection has automatic delivery on. A password you enter for the send takes
precedence for that send only and is never saved. Without a saved password,
enter one for the send. After a lost response, check the existing attempt's outcome before trying
another send. Its result identifies the destination of that attempt separately
from the currently selected connection.

A router's password is its own saved fact, separate from automatic delivery.
Under **Connections** you save it explicitly, which is your consent to keeping
it; saving again replaces it, and removing it deletes it. Before keeping it,
Routevane signs in to the router once with that password and changes nothing
there. A password the router refuses is not saved, and a password saved earlier
stays. If the router accepts it, the password is saved as checked. If the router
accepts it but has no interface of the connection's name, the password is saved
and the interface is what to correct. If the router cannot be reached, the
password is saved without being checked, and the next send is the first to try
it. See [ADR 0059](adr/0059-saving-a-password-checks-it-first.md). Saving a password for
a router that needs one is currently available only on Windows, where Routevane
keeps it in the Windows credential store. The registry records only that a
password is held, never the password. On Linux or macOS, use manual delivery and
enter the password for each send; it is not saved. A local target such as
sing-box needs no password, so its automatic delivery is available on all three
CLI platforms without a credential entry. See
[ADR 0050](adr/0050-saved-connection-credential.md).

For unattended delivery, add a connection under **Connections**. Supply the
address and the fields for this format, including the interface for Keenetic. When the deployer needs a password, save it, then turn on automatic
delivery, which requires the saved password. On the profile's **Publishing**
tab, select that connection for the format and set the profile to
daily or weekly refresh. The scheduler then:

1. refreshes the profile and rebuilds each format independently;
2. considers only an artifact successfully published by that same run;
3. sends it through the connection selected for that format when automatic delivery is enabled;
4. uses the same probe, compatibility check, verified backup, deploy, verify,
   and rollback lifecycle as a manual send.

A failed format is not delivered from an older file, a failed device does not
stop other formats, and the previously published artifact remains available.
Disabling automatic delivery keeps the saved password. Removing the password
also turns automatic delivery off for a router that needs one. Changing a
connection's address, account or interface deletes the saved password and turns
automatic delivery off, and so does forgetting the connection, which also detaches
it from the formats using it without deleting their files or subscriptions and retires its
route-ownership scope without changing the router.
The consent, binding, and credential-free target rules are recorded in
[`docs/adr/0031-explicit-scheduled-device-delivery.md`](adr/0031-explicit-scheduled-device-delivery.md);
the saved password is recorded in
[`docs/adr/0050-saved-connection-credential.md`](adr/0050-saved-connection-credential.md).

The Keenetic RCI interface, including its route `comment` property, is not covered
by a vendor specification. The deployer is verified against a faithful device
double and **has not been accepted against a physical router in this repository's
environment**. It refuses what it cannot confirm rather than guessing. The
boundary and its verification limits are recorded in
[`docs/adr/0008-device-deployment-boundary.md`](adr/0008-device-deployment-boundary.md)
and [`ADR 0034`](adr/0034-keenetic-route-descriptions-from-plan-provenance.md).

## External plugins

Use the [tested plugin examples](../examples/plugins/README.md) for installation
and the [SDK contract](../sdk/routevaneplugin/README.md) for development.

## Applying a rule set to a local sing-box

The `singbox` target can be applied to a sing-box installation on this machine.
The destination is the file your own configuration declares:

```json
{
  "route": {
    "rule_set": [
      { "tag": "routevane", "type": "local", "format": "source", "path": "C:/sing-box/routevane.json" }
    ]
  }
}
```

Set `path` to the absolute destination on your machine, such as
`C:/sing-box/routevane.json` on Windows or `/etc/sing-box/routevane.json` on Linux.
Relative paths are refused: sing-box resolves them against its runtime working
directory or file manager, which can differ from the configuration directory.
Routevane cannot establish that runtime directory from the configuration file.
Use a concrete filename. Paths containing `{tag}` are also refused because
substitution depends on the installed sing-box version.

```powershell
./routevane deploy --artifact ID --target singbox --device file:///C:/sing-box/config.json
./routevane deploy --artifact ID --target singbox --device file:///C:/sing-box/config.json --confirm
```

A local deployment takes no account, no interface, and no credential; supplying
one is refused rather than ignored. The lifecycle is the same as for a device:
probe, backup, deploy, verify, and rollback on failure. The backup records the
previous rule set, including the case where there was none, so a rollback
restores exactly what was there.

A configuration that declares no local source rule set is refused before any file
is touched. Verification proves the file on disk is the published artifact and
still passes the sing-box validator; it does **not** prove a running sing-box
reloaded it. Confirm the new rules in the running instance; restart or reload
sing-box if its local-file watcher has not applied the change.
