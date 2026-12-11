---
status: adopted
---

# ADR 0045: reviewed security repairs for web dependencies

## Context

Nuxt's Nitro 2 integration requires listhen, which directly uses node-forge's
certificate APIs. Boundaries, Stylelint and Nitro also require micromatch's
braces APIs. Current compatible consumer releases retain these dependencies.
Their upstream releases contain
[GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)
and [GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv),
respectively. Older versions do not escape the affected ranges.

Removing architecture or stylesheet checks would lose required protection.
Substituting picomatch for micromatch or srvx for listhen does not preserve their
APIs. A Nitro 3 beta migration would change Nuxt's server integration and leave
the independent lint dependency paths unresolved.

## Decision

Keep the existing consumers and the full npm audit of development, optional and
peer dependencies at High severity. Use explicitly identified repairs:

- Override braces with the published MIT
  `@dieub/braces-depth-guard@3.0.3-pn.3`. Its immutable lockfile integrity pins
  the guard-only derivative of braces 3.0.3. It bounds string parsing and
  direct AST recursion to 100 levels, including caller-supplied cyclic children.
  It preserves the callable CommonJS API, compilation and expansion behavior
  below that bound. This limit addresses stack exhaustion; it does not add a
  general expansion-cardinality or AST-width budget.
- node-forge was first overridden with a local derivative of the official 1.4.0
  tarball carrying only the nested DigestAlgorithm check from upstream
  [PR 1152](https://github.com/digitalbazaar/forge/pull/1152). Upstream
  node-forge 1.4.1 fixes the High advisories published against 1.4.0 after the
  derivative was made, and 1.4.3 rejects the same upstream DigestAlgorithm test
  vector through the default signature-verification API. The override now pins
  the upstream release `node-forge@1.4.3`, and the derivative, its provenance
  and its advisory recognition were removed together, as the maintenance rule
  below requires. The ordinary npm audit covers it like any other dependency.

The web security command verifies the repaired braces identity in the manifest
and lockfile and the installed forge consumer, runs the security and
compatibility regressions, and runs the existing full npm audit. It
additionally queries the same npm advisory service under the original
`braces@3.0.3` identity. Only the repaired advisory with its reviewed URL,
title, severity and affected range is recognized as fixed. Another
High/Critical advisory, or a change to one of those fields, blocks the command.
Lower severities remain visible and registry errors fail closed. Changing a
package name alone never establishes remediation.

## Archive handling in the build toolchain

The dependency locks resolve cross-spawn 7.1.2 and the web build resolves
ws 8.23.2 within their existing version ranges. Several High advisories affecting
tar 7 require tar 8.0.2 or newer. Tar 8 changes the streaming API. The overrides
apply to the consumers in Routevane's Node 24 build:

- Nitro's file tracer uses Mapbox's binary lookup to locate native modules.
  Its dependency uses tar 8.1.7. Routevane invokes the lookup only. The Mapbox
  command-line packer and installer expect tar 7's callbacks and streams.
- Electron Builder extracts its downloaded toolsets with a file path and
  `strip: 1`. Its app-builder-lib dependency uses tar 8.1.7.
- Electron Rebuild resolves node-gyp 13.2.0, which uses tar 8's input API to
  extract Node headers. Routevane sets `npmRebuild: false` for its desktop package.

On dependency updates, check native binary tracing and extraction of a real
toolset archive. Revisit the overrides when the consumers adopt tar 8 upstream.
See the [tar migration guide](https://github.com/isaacs/node-tar#migration-from-version-7)
and the [Electron Builder dependency issue](https://github.com/electron-userland/electron-builder/issues/10683).

## Verification and maintenance

The regression controls must fail against the unmodified dependencies and pass
against the repairs. Brace tests cover string and AST
depth, cyclic children, escaped patterns, ranges and real micromatch APIs.
Architecture allow/deny behavior, stylesheet discovery, Nuxt generation and dev
server lifecycle remain covered by the existing mandatory checks.

These repairs are maintained with the product. Any source, package identity,
upstream advisory or patch change requires review and the affected regression
and integration checks. Monitor upstream releases when updating web
dependencies. Replace each derivative with a compatible supported fixed release
when it preserves the same behavior and passes the full gates; remove its repair
recognition and local source together. An unrelated package update does not
justify enlarging the recognized advisory set.

Restoring the prior manifest and lockfile, then reinstalling them, rolls back
the dependency change. It also restores the High findings, so that state cannot
pass the security gate or serve as an accepted release candidate.
