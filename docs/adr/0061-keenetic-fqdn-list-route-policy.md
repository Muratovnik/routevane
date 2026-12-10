---
status: adopted
---

# ADR 0061: an output can require the tunnel for a list

A Keenetic DNS route with the exclusive option drops matching traffic when its
interface goes down. Some lists must retain that protection when their manual
groups move into Routevane. An output-wide switch would also block unrelated
lists on the same connection. Keenetic documents the independent `auto` and
`reject` arguments in its [5.0 release notes](https://support.keenetic.com/starter/kn-1121/en/53102-os-5-0.html).

Store the selected list IDs with the output. At delivery, join the file's
entries with their list identities in its immutable plan snapshot. Apply the
selected policy to every shard of that list. A missing or ambiguous identity
stops delivery. Old files keep their bytes, and a policy change takes effect
on the next send without requiring another build. Configuration transfer carries
the selection and remaps custom list IDs with the corresponding lists.

[ADR 0040](0040-exact-fqdn-output-ownership.md) governs ownership of each group.
Record the route's verified exclusive flag with the group's exact name,
interface and entries. Older ledger entries read as non-exclusive.
Changing or removing an observed exclusive route requires evidence that
Routevane previously wrote that policy. An exclusive flag set on an otherwise
owned route outside Routevane stops the send before backup or mutation.
The normal read-back and rollback lifecycle covers both enabling and disabling
the policy.

When comparing a protected manual group, count only routes on the same
interface that also have the exclusive flag. This applies to both the observed
state and the proposed send. A higher-priority list can cover a parent domain
without protecting its children. In that case the manual group is still needed.
