---
status: adopted
---

# ADR 0033: Portable configuration transfers use fresh identities

## Context

An operator needs to move authored Routevane configuration to a new machine
without moving credentials, published files, observation history, bearer
subscriptions, or source-machine database identities. Reusing SQLite ids would
also make a transfer an accidental persistence protocol rather than a portable
configuration document.

## Decision at v1.3

`config-transfer-v1.3` exports strict canonical JSON from one read snapshot.
Operator-owned records use deterministic transfer-local references; catalog
references remain catalog ids. Applying a previewed document only succeeds on a
fresh database and creates fresh persistent identities in one transaction.
Each route also carries its ordered service references so overlap ownership
survives the move. The settings carry the complete library default priority,
with custom-list ids rewritten to transfer-local references. The importer accepts
v1.2 and v1.1 documents: route priority remains readable, while an absent library
default falls back to canonical catalog order.

The transfer excludes credentials, tokens, hashes, publication pointers,
artifacts, history, observations, browser preferences, caches, backups, audits,
timestamps, and operator-added HTTP sources. A source URL can contain a
credential in its host, path, or query, so no URL-shape heuristic makes it safe
to export. The document records only how many custom sources were omitted and
preview warns that they must be recreated. A disabled reference to an omitted
source is omitted with it; enabled/disabled choices for catalog sources remain
portable. A v1 document containing a custom source URL is refused.
The importer still recognizes a legacy `config-transfer-v1.0` document only
when it has neither a custom source URL nor the v1.1 omission field. This lets a
non-sensitive old file move forward. V1.1 and v1.2 files remain readable;
v1.3 exports use that version so importers that do not understand the library default
priority fail cleanly rather than silently discarding the order.

Device metadata may transfer, but credentials and automatic delivery do not;
output publication and subscription state remain empty. Preview and apply
receive the same raw UTF-8 JSON document. The preview digest travels in the
`X-Routevane-Transfer-Digest` request header during apply, so an envelope cannot
rewrite duplicate keys or reduce the document's own size budget. Duplicate keys
at any depth are refused. Export, preview, apply, and the browser share a 64 MiB
limit. This covered the stored maximum at that revision — including 200 routes with up to
512 list-local domains each and 16,384 membership/verdict rows — with headroom;
export refuses a document above it instead of creating an unusable file.

A destination must already carry every referenced catalog target and may not
depend on a `catalog/local` service. Target metadata is re-derived from that
destination's catalog and renderer registry.

## Consequences

The transfer is intentionally not a backup or a migration path for an existing
installation. Operators preview before apply and re-enter device credentials
before enabling automatic delivery. They also recreate operator-added HTTP
sources after transfer. A future schema revision requires a new versioned
document contract rather than silently accepting extra fields.

## Current contract

The writer now emits `config-transfer-v1.4`, using the profile/list vocabulary
from [ADR 0039](0039-one-product-vocabulary-across-binary-api-and-storage.md).
The current shared size limit is 96 MiB; see the
[transfer guide](../usage.md#moving-configuration-to-another-computer) for the
operator procedure and compatibility rules.

Validation preserves supported stored states. A live category can become empty,
and a list can leave it while the profile retains that list's priority, exclusion
or domain override. These preferences travel unchanged while the list still
exists. Deleted-list preferences are omitted from the document; explicit list
and category selections must still resolve. The importer does not materialize
new category members into a stored priority: doing so would change their order
relative to members added after the transfer. Profile creation retains its
nonempty-composition requirement.

Fresh custom-list identities preserve the relative order encoded by the
exporter's numbered references. This keeps the canonical fallback order of
unranked category members stable without adding authored priority positions.

Default priority and catalog-source choices are projected from the exported
snapshot, without consulting a newer mutable library overlay. Export leaves the
source's saved profiles unchanged.
