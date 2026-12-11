---
status: adopted
---

# ADR 0062: mixed entries and linked sources in custom lists

[ADR 0024](0024-operator-defined-services.md) gives a custom list a reusable
identity. A manual Keenetic group can contain names and addresses together.
A domain-only list would lose part of that group. Expanding profile overrides
would duplicate the same corrections in every profile that uses it.

## Decision

Keep the existing list identity and the `domains` field for stored and
transferred data. Each value now represents a domain suffix, an IP address
or a CIDR network. The list accepts up to 1,024 explicit entries. The
separate limit of 64 domain overrides per list in a profile stays in place.
Changing only the title preserves the current entries and linked sources.

An operator can keep HTTPS file links or freeze the inspected values as
manual entries. Creating the list and its links is one database transaction.
A linked list may have no manual entries. The inspection request writes
nothing and cannot guarantee the next download will contain the same data.
A successful refresh of a mixed source replaces its preceding observations
so withdrawn addresses stop contributing immediately. A failed read follows
the existing observation and publication rules. Configuration transfer
omits source URLs, so linked sources must be restored on the receiving side.

For custom lists, keep addresses that an operator supplies by hand or
links through a feed, even when the list includes names. The
[domain preference](0057-keep-addresses-beside-domains.md) still applies
to addresses inferred from DNS. A list can contain an address for a service that the name does not reach.
The planner still checks special-use addresses, network width, exclusions
and target support. Feeds retain their community classification. The parser
skips exact names in Mihomo YAML and nested files. Turning an exact
name into a suffix would also route every subdomain.

## Moving a router group

The operator reviews the observed entries before copying them.
The client derives a stable request ID from the format, router, interface
and group name. A second comparison cannot silently duplicate a previous
copy or overwrite changed entries. One request
creates the list, attaches it to the profile and records the output's
[blocking policy](0061-keenetic-fqdn-list-route-policy.md). A retry with the same request ID
and payload returns the same list. A failed transaction leaves no partial
attachment. The router keeps its original group until the owner removes it.

[The Keenetic DNS renderer](0017-keenetic-dns-based-routing-target.md)
splits a list into groups of at most 300 entries. The number of groups
depends on what survives planning. Format-specific limits still apply.
