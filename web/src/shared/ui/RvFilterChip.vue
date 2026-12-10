<script setup lang="ts">
withDefaults(defineProps<{ pressed?: boolean; disabled?: boolean }>(), {
  pressed: undefined,
})
</script>

<template>
  <button
    type="button"
    class="rv-filter-chip"
    :aria-pressed="pressed"
    :disabled="disabled"
  >
    <slot />
  </button>
</template>

<style scoped>
.rv-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--rv-space-2);
  min-height: var(--rv-control-compact);
  padding: var(--rv-space-1) var(--rv-space-3);
  color: var(--rv-color-ink-muted);
  font: inherit;
  font-size: var(--rv-text-dense);
  max-width: 100%;
  white-space: normal;
  background: var(--rv-color-surface);
  border: var(--rv-border-hair) solid var(--rv-color-rule);
  border-radius: var(--rv-radius-md);
  cursor: pointer;
}

.rv-filter-chip[aria-pressed='true'] {
  color: var(--rv-color-accent-ink);
  background: var(--rv-color-accent-quiet);
}

/* A chip that cannot be pressed says so, rather than accepting a press that
   provably changes nothing. It is drawn as every unavailable control is: flat,
   in the disabled ink, edged with the faint rule and at full opacity. A chip
   that is pressed keeps the accent at low emphasis, as an unavailable switch
   that is on does, so the filter in force still reads as the one in force. */
.rv-filter-chip:disabled {
  color: var(--rv-color-ink-disabled);
  background: transparent;
  border-color: var(--rv-color-rule);
  cursor: not-allowed;
}

.rv-filter-chip[aria-pressed='true']:disabled {
  background: var(--rv-color-accent-quiet);
}
</style>
