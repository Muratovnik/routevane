<script setup lang="ts">
import { computed, nextTick } from 'vue'

import { useLocale } from '@/shared/i18n/useLocale'
import RvIcon from '@/shared/ui/RvIcon.vue'
import RvMenu from '@/shared/ui/RvMenu.vue'

defineOptions({ inheritAttrs: false })

const props = defineProps<{
  label: string
  disabled?: boolean
  /** Zero-based position among the rows that can move relative to one another. */
  index: number
  count: number
}>()
const emit = defineEmits<{ move: [offset: number] }>()
const { t } = useLocale()

const items = computed(() => [
  { key: 'up', label: t('profile.priority.up'), disabled: props.index <= 0 },
  {
    key: 'down',
    label: t('profile.priority.down'),
    disabled: props.index >= props.count - 1,
  },
])
const move = async (offset: number, event?: KeyboardEvent): Promise<void> => {
  const to = props.index + offset
  if (props.disabled || offset === 0 || to < 0 || to >= props.count) return
  const handle = event?.currentTarget
  emit('move', offset)
  // Moving a focused row in the DOM can send focus to the document body.
  // The menu restores its own trigger when it closes.
  if (!(handle instanceof HTMLButtonElement)) return
  await nextTick()
  if (document.activeElement === document.body) handle.focus()
  if (document.activeElement === handle)
    handle.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
</script>

<template>
  <button
    v-if="disabled"
    v-bind="$attrs"
    class="rv-priority-handle"
    :class="{ 'rv-priority-handle--numbered': $slots.default }"
    type="button"
    disabled
    :aria-label="label"
  >
    <RvIcon name="drag" />
    <slot />
  </button>
  <RvMenu
    v-else
    :items="items"
    :label="label"
    @select="move($event === 'up' ? -1 : 1)"
  >
    <template #trigger>
      <!-- ArrowDown normally opens a menu. Here it moves the row, while
           Enter, Space and a click still open the menu. -->
      <button
        v-bind="$attrs"
        class="rv-priority-handle"
        :class="{ 'rv-priority-handle--numbered': $slots.default }"
        type="button"
        @keydown.up.capture.stop.prevent="move(-1, $event)"
        @keydown.down.capture.stop.prevent="move(1, $event)"
        @keydown.home.capture.stop.prevent="move(-index, $event)"
        @keydown.end.capture.stop.prevent="move(count - index - 1, $event)"
      >
        <RvIcon name="drag" />
        <slot />
      </button>
    </template>
  </RvMenu>
</template>

<style scoped>
.rv-priority-handle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--rv-space-1);
  width: 100%;
  min-height: var(--rv-control-compact);
  scroll-margin-block-start: var(--rv-control-default);
  padding: 0;
  color: var(--rv-color-accent-ink);
  font: inherit;
  font-size: var(--rv-text-meta);
  font-variant-numeric: tabular-nums;
  background: transparent;
  border: 0;
  border-radius: var(--rv-radius-sm);
  cursor: grab;
  touch-action: none;
}

.rv-priority-handle--numbered {
  justify-content: start;
  color: var(--rv-color-ink-muted);
}

.rv-priority-handle:active {
  cursor: grabbing;
}

.rv-priority-handle:disabled {
  cursor: not-allowed;
  color: var(--rv-color-ink-disabled);
}

.rv-priority-handle:focus-visible {
  outline: var(--rv-border-mark) solid var(--rv-color-focus);
  outline-offset: calc(-1 * var(--rv-border-mark));
}

.rv-priority-handle:hover:not(:disabled),
.rv-priority-handle[aria-expanded='true'] {
  background: var(--rv-color-surface-hover);
}
</style>
