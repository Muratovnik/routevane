<script setup lang="ts">
import {
  DropdownMenuContent,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from 'reka-ui'
import { ref } from 'vue'

import type { IconName, MenuItem } from '@/shared/ui/types'
import RvIcon from '@/shared/ui/RvIcon.vue'
import RvMenuItem from '@/shared/ui/RvMenuItem.vue'

/**
 * A compact action or choice menu.
 *
 * The panel is a viewport overlay portalled to the document body, so a table or
 * a sheet never has to own its geometry and never grows its own scroll box
 * around it. Grouped choices are a submenu rather than a longer flat list:
 * ArrowRight or a click opens one, ArrowLeft returns to the item that opened it,
 * and Escape closes the menu.
 */
const props = defineProps<{
  disabled?: boolean
  items: MenuItem[]
  /** Accessible name of the trigger, e.g. "Actions for list X". */
  label: string
  /**
   * Overflow menus stay icon-only (the `dots` glyph); primary choice menus name
   * themselves with `triggerText` and draw a leading glyph only when one is given.
   */
  triggerIcon?: IconName
  triggerText?: string
}>()

const emit = defineEmits<{
  select: [key: string]
}>()

const grouped = (item: MenuItem): boolean =>
  item.children !== undefined && item.children.length > 0

// A panel whose items carry glyphs keeps the glyph column for every item in it,
// so the names do not start on different lines.
const hasGlyphs = (items: MenuItem[]): boolean =>
  items.some((item) => item.icon !== undefined)

const choose = (item: MenuItem): void => {
  if (item.disabled !== true) emit('select', item.key)
}

const openGroups = ref(new Set<string>())
const dismissedGroups = new Set<string>()

// Reka's hover opener can still be queued after a click opens a group. Once
// that group closes, a delayed request must wait for fresh input on its trigger.
const changeGroup = (key: string, open: boolean): void => {
  if (open) {
    if (!dismissedGroups.has(key)) openGroups.value.add(key)
  } else if (openGroups.value.delete(key)) {
    dismissedGroups.add(key)
  }
}

const renewGroupIntent = (key: string, event: Event): void => {
  if (event instanceof KeyboardEvent) {
    const trigger = event.currentTarget as HTMLElement
    const openingArrow =
      getComputedStyle(trigger).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
    if (!['Enter', ' ', openingArrow].includes(event.key)) return
  }
  dismissedGroups.delete(key)
}

// Closing normally hands the keyboard back to the trigger. When the chosen
// action has already moved it somewhere else — a dialog that opened and took
// its first field — the trigger does not take it back a frame later, because
// that late focus would blur the field and undo what was typed into it.
const onCloseAutoFocus = (event: Event): void => {
  const active = document.activeElement
  if (
    !(active instanceof HTMLElement) ||
    active === document.body ||
    active.closest('.rv-menu__panel') !== null ||
    active.closest('.rv-menu__trigger') !== null
  ) {
    return
  }
  event.preventDefault()
}
</script>

<template>
  <DropdownMenuRoot>
    <DropdownMenuTrigger
      v-if="$slots.trigger"
      as-child
      :aria-label="label"
      :disabled="disabled === true"
    >
      <slot name="trigger" />
    </DropdownMenuTrigger>
    <DropdownMenuTrigger
      v-else
      :aria-label="label"
      class="rv-menu__trigger"
      :class="{ 'rv-menu__trigger--text': triggerText !== undefined }"
      :disabled="disabled === true"
    >
      <RvIcon
        v-if="triggerIcon !== undefined || triggerText === undefined"
        :name="triggerIcon ?? 'dots'"
      />
      <span v-if="triggerText !== undefined">{{ triggerText }}</span>
      <RvIcon v-if="triggerText !== undefined" name="chevron" />
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        align="end"
        class="rv-menu__panel"
        :collision-padding="8"
        :side-offset="4"
        @close-auto-focus="onCloseAutoFocus"
      >
        <template v-for="item in props.items" :key="item.key">
          <DropdownMenuSeparator
            v-if="item.separatorBefore === true"
            class="rv-menu__separator"
          />
          <DropdownMenuSub
            v-if="grouped(item)"
            :open="openGroups.has(item.key)"
            @update:open="changeGroup(item.key, $event)"
          >
            <DropdownMenuSubTrigger
              class="rv-menu__item"
              :disabled="item.disabled === true"
              @click.capture="renewGroupIntent(item.key, $event)"
              @keydown.capture="renewGroupIntent(item.key, $event)"
              @pointermove.capture="renewGroupIntent(item.key, $event)"
            >
              <RvIcon v-if="item.icon !== undefined" :name="item.icon" />
              <span
                v-else-if="hasGlyphs(props.items)"
                aria-hidden="true"
                class="rv-menu__item-icon-slot"
              />
              <span class="rv-menu__item-label">{{ item.label }}</span>
              <RvIcon class="rv-menu__item-next" name="chevron" />
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent
                class="rv-menu__panel"
                :collision-padding="8"
                :side-offset="4"
              >
                <RvMenuItem
                  v-for="child in item.children"
                  :key="child.key"
                  :icon-column="hasGlyphs(item.children ?? [])"
                  :item="child"
                  @select="choose(child)"
                />
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>

          <RvMenuItem
            v-else
            :icon-column="hasGlyphs(props.items)"
            :item="item"
            @select="choose(item)"
          />
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>

<style scoped>
.rv-menu__trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--rv-control-compact);
  height: var(--rv-control-compact);
  padding: 0;
  color: var(--rv-color-ink-muted);
  background: transparent;
  border: var(--rv-border-hair) solid transparent;
  border-radius: var(--rv-radius-md);
  cursor: pointer;
}

/* Unavailable, the trigger is drawn as every unavailable control is: the
   disabled ink at full opacity and no ground. A trigger has no edge at rest,
   so it has none to give up, and a pointer over it changes nothing. */
.rv-menu__trigger:disabled {
  color: var(--rv-color-ink-disabled);
  background: transparent;
  cursor: not-allowed;
}

.rv-menu__trigger:hover:not(:disabled) {
  color: var(--rv-color-ink);
  background: var(--rv-color-surface-hover);
}

.rv-menu__trigger[data-state='open'] {
  color: var(--rv-color-ink);
  background: var(--rv-color-surface-hover);
}

.rv-menu__trigger--text {
  gap: var(--rv-space-2);
  width: auto;
  padding: 0 var(--rv-space-3);
  color: var(--rv-color-ink);
  font-weight: 600;
  font-size: var(--rv-text-dense);
  font-family: inherit;
}
</style>

<!-- The panel and its items are styled outside the scoped block above, and they
     have to be. `PopperContent` renders its own positioning wrapper as this
     component's root element, so the scope attribute lands on that wrapper while
     these classes land on the element inside it: a scoped rule would compile to
     `.rv-menu__panel[data-v-…]` and match nothing, leaving an open menu as
     unpainted text over the page. The `rv-menu__` names are this component's
     alone, so an unscoped block claims nothing else. -->
<style>
.rv-menu__panel {
  z-index: 7;
  display: grid;
  min-width: var(--rv-overlay-min-width);
  max-width: calc(100dvw - var(--rv-space-4));

  /* The positioner states how much room is left on the side it chose;
     a panel taller than that would bleed past the viewport edge. */
  /* stylelint-disable custom-property-pattern -- Reka names the room it measured. */
  max-height: min(
    var(--rv-overlay-height),
    var(--reka-dropdown-menu-content-available-height, var(--rv-overlay-height))
  );
  /* stylelint-enable custom-property-pattern */
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: var(--rv-space-1);
  background: var(--rv-color-surface-raised);
  border: var(--rv-border-hair) solid var(--rv-color-rule-raised);
  border-radius: var(--rv-radius-md);
  box-shadow: var(--rv-shadow-raised);
  animation: rv-menu-in var(--rv-motion-fast) var(--rv-motion-ease-out);
}

@keyframes rv-menu-in {
  from {
    box-shadow: var(--rv-shadow-panel);
  }
}

.rv-menu__item {
  display: flex;
  gap: var(--rv-space-2);
  align-items: center;
  min-height: var(--rv-control-default);
  padding: 0 var(--rv-space-3);
  color: var(--rv-color-ink);
  font-size: var(--rv-text-dense);
  font-family: inherit;
  text-align: start;
  text-decoration: none;
  background: transparent;
  border: 0;
  border-radius: var(--rv-radius-sm);
  cursor: pointer;
  overflow-wrap: anywhere;
}

/* A real separator, so assistive technology hears where one group ends. */
.rv-menu__separator {
  height: var(--rv-border-hair);
  margin-block: var(--rv-space-1);
  background: var(--rv-color-rule-raised);
}

.rv-menu__item[data-highlighted] {
  background: var(--rv-color-surface-raised-hover);
  outline: none;
}

.rv-menu__item[data-disabled] {
  color: var(--rv-color-ink-disabled-raised);
  cursor: not-allowed;
}

.rv-menu__item .rv-icon {
  color: var(--rv-color-ink-tertiary);
}

.rv-menu__item[data-disabled] .rv-icon {
  color: inherit;
}

.rv-menu__item-label {
  min-width: 0;
}

/* The glyph's own box, kept empty: the column an item without a glyph reserves
   when its neighbours have one. */
.rv-menu__item-icon-slot {
  flex: none;
  width: 1rem;
  height: 1rem;
}

.rv-menu__item-next {
  margin-left: auto;
  transform: rotate(-90deg);
}
</style>
