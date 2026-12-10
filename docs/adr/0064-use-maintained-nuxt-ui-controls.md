---
status: adopted
---

# ADR 0064: use maintained Nuxt UI controls behind the shared components

## Context

[ADR 0035](0035-nuxt-ui-component-mechanics.md) introduced Nuxt UI for
interaction mechanics. Reimplementing ordinary fields, menus or dialogs in
individual screens would still leave Routevane responsible for their keyboard
behavior, focus, validation and accessibility. The product needs ready-made
controls with a consistent appearance across screens.

## Decision

Use the maintained Nuxt UI component when it supports the required behavior.
Feature code calls the shared `Rv*` component. That component delegates to the
library and maps its slots and theme roles to Routevane's semantic tokens
through the `--ui-*` bridge. The application root mounts `UApp`. The current
mappings for text fields, choices, buttons, switches, tooltips and dialogs are
in [UI components](../UI.md#components).

A shared component may keep another implementation for a specific behavior
the library cannot provide. For example, the menu must be able to cancel a
late hover-open after a keyboard close, and a collapsed disclosure must retain
its draft while becoming inert. ADR 0035 documents the reproductions and when
to reconsider them. Recheck these exceptions on relevant library upgrades.

The list of feature components that still draw a native control lives in
`web/eslint.config.mjs` as `NATIVE_CONTROL_EXCEPTIONS`. Remove a file when its
last such control moves to a shared component. New feature controls use the
shared components. The ESLint configuration spec catches stale exceptions and
checks the restriction on feature code; keyboard and browser tests cover the
behavior of each changed control.

## Consequences

The application keeps its existing feature-facing component API and visual
tokens. A library upgrade can change focus, positioning or keyboard behavior
without changing that API, so verify those interactions in the affected flows.
This decision supersedes the adoption and migration criteria in ADR 0035.
