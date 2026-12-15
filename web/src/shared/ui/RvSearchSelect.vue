<script setup lang="ts" generic="T extends string | string[]">
import type { CommandPaletteGroup } from '@nuxt/ui'
import { portalTargetInjectionKey } from '@nuxt/ui/composables/usePortal'
import {
  computed,
  h,
  inject,
  ref,
  useId,
  watch,
  type FunctionalComponent,
} from 'vue'

import type { ChoiceGroup, ChoiceOption, IconName } from '@/shared/ui/types'
import { useLocale } from '@/shared/i18n/useLocale'
import { fieldLabelKey } from '@/shared/lib/fieldLabel'
import RvIcon from '@/shared/ui/RvIcon.vue'

/**
 * A choice with a search field above its list.
 *
 * Nuxt UI draws it as a command palette in a popover: a labelled trigger, a
 * portalled panel with the search at its top, named runs and a bounded
 * scrolling list. The palette keeps its search outside the list it drives,
 * which is what the accessibility audit asks of a listbox. At field size the
 * trigger is drawn as a field and the panel is as wide as it; at compact size
 * the trigger stands among filter chips and the panel takes the panel measure,
 * because a panel as narrow as a chip would cut the choices it lists. The
 * matching, what may be chosen and when the panel closes are decided here.
 */
const props = defineProps<{
  modelValue: T
  options?: ChoiceOption[]
  groups?: ChoiceGroup[]
  label?: string
  toggleLabel?: string
  inputId?: string
  describedBy?: string
  labelledBy?: string
  invalid?: boolean
  loading?: boolean
  loadingLabel?: string
  size?: 'default' | 'compact'
  /**
   * Draws the compact trigger as a filter chip: a chip's ink, ground and edge
   * at rest, so a trigger among chips is not brighter than they are.
   */
  chip?: boolean
  /**
   * With `chip`, whether the trigger names a chosen value, so that it takes the
   * pressed chip's accent as the chips beside it do when they are chosen.
   */
  marked?: boolean
  placeholder: string
  triggerLabel?: string
  searchLabel?: string
  emptyLabel?: string
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: T] }>()
defineSlots<{ option?: (props: { option: ChoiceOption }) => unknown }>()
const { t } = useLocale()

// The library draws its icons in its own places and colours when it is handed
// components; this product's glyphs keep it from fetching or injecting a set.
// The attributes the library hands its icon — its size, colour and slot
// name — are passed on to the glyph.
const glyph =
  (name: IconName): FunctionalComponent =>
  (_props, { attrs }) =>
    h(RvIcon, { ...attrs, name })
const chevronGlyph = glyph('chevron')
const checkGlyph = glyph('check')
const searchGlyph = glyph('search')
const workingGlyph = glyph('refresh')

// The palette's own search is not used — the groups it is handed are already
// the matches — but it still caps each group, so the cap is lifted.
const paletteFuse = { resultLimit: Number.POSITIVE_INFINITY }

const multiple = computed(() => Array.isArray(props.modelValue))
const field = computed(() => props.size === 'default')
const open = ref(false)
const query = ref('')
const unavailable = computed(() => props.disabled === true || props.loading)
watch(unavailable, (value) => {
  if (value) open.value = false
})
// A closed panel forgets what was typed into it, so it reopens on everything.
watch(open, (value) => {
  query.value = ''
  measureRoom(value)
})

// A panel opened inside a dialog is portalled into it (RvDialog), and the
// dialog clips what reaches past its edge. The positioner is told the dialog
// is the room it has, so the panel flips or shortens instead of being cut.
const portalTarget = inject(portalTargetInjectionKey, undefined)
const boundary = ref<Element | null>(null)
const measureRoom = (open: boolean): void => {
  if (!open) return
  const target = portalTarget?.value
  boundary.value =
    typeof target === 'string' && target !== 'body'
      ? document.querySelector(target)
      : null
}

const runs = computed(
  () => props.groups ?? [{ key: '', label: '', options: props.options ?? [] }],
)
const choices = computed(() => runs.value.flatMap((group) => group.options))
const selected = computed(() =>
  choices.value.find((option) => option.value === props.modelValue),
)
// The label the field this choice stands in drew for it, when there is one.
const enclosingField = inject(fieldLabelKey, undefined)
const fieldLabel = computed(() => {
  const drawn = enclosingField?.value
  return drawn?.inputId === props.inputId ? drawn : undefined
})
// What the choice is called: the caller's heading, else the label of its
// field. A caller with neither is named by its placeholder as a last resort,
// which says what it shows rather than what it chooses.
const heading = computed(
  () =>
    props.label ??
    props.toggleLabel ??
    fieldLabel.value?.label ??
    props.placeholder,
)
// What a reader's software follows from the trigger to the words that name it.
const namedBy = computed(() => props.labelledBy ?? fieldLabel.value?.labelId)
const search = computed(() => props.searchLabel ?? t('choice.search'))
const empty = computed(() => props.emptyLabel ?? t('choice.empty'))
// A bound choice stays on screen while the control is busy: swapping it for the
// placeholder would state that nothing is chosen. Only when nothing is chosen
// does a busy control say what it is waiting for.
const shown = computed(() => {
  const chosen = props.triggerLabel ?? selected.value?.label
  if (chosen !== undefined) return chosen
  if (props.loading === true) return props.loadingLabel ?? props.placeholder
  return props.placeholder
})

// Matching is by name, by the compared fact and by the run's own name, the
// same way in both sizes; the library is told not to filter again.
const matches = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  return runs.value
    .map((group) => ({
      ...group,
      options: group.options.filter((option) =>
        [
          option.label,
          option.value,
          option.mono ?? '',
          option.note ?? '',
          group.label,
        ]
          .join(' ')
          .toLocaleLowerCase()
          .includes(needle),
      ),
    }))
    .filter((group) => group.options.length > 0)
})

// One choice as the library lists it, with the facts the slots draw.
type Entry = {
  description?: string
  disabled?: boolean
  glyph?: IconName
  label: string
  mono?: string
  note?: string
  option?: ChoiceOption
  value?: string
  warning?: string
}

const item = (option: ChoiceOption): Entry => ({
  description: option.note,
  disabled: option.disabled === true,
  glyph: option.icon,
  label: option.label,
  mono: option.mono,
  note: option.note,
  option,
  value: option.value,
  warning: option.warning,
})
const paletteGroups = computed<CommandPaletteGroup[]>(() =>
  matches.value.map((group) => ({
    id: group.key === '' ? 'choices' : group.key,
    ignoreFilter: true,
    items: group.options.map(item),
    label: group.label || heading.value,
  })),
)

const choose = (value: unknown): void => {
  const valid = (entry: unknown): entry is string =>
    typeof entry === 'string' &&
    choices.value.some((choice) => choice.value === entry && !choice.disabled)
  if (unavailable.value) return
  if (multiple.value) {
    if (Array.isArray(value) && value.every(valid))
      emit('update:modelValue', value as T)
    return
  }
  if (valid(value)) emit('update:modelValue', value as T)
}

const panelContent = computed(() => ({
  align: 'start' as const,
  'aria-label': heading.value,
  collisionBoundary: boundary.value ?? undefined,
  'data-rv-choice-panel': 'palette',
}))

// The trigger takes the caller's id only when there is one: an absent id must
// not replace the one the library gives a trigger nobody labels.
const triggerId = computed(() =>
  props.inputId === undefined ? {} : { id: props.inputId },
)
// The nested input inherits the field's ID unless it gets one of its own.
const searchId = useId()
// Reka references its generated trigger ID even when the field replaces it.
// Use the panel's own label. The palette can already own keyboard focus by
// the time the popover mounts, so its autofocus event is not guaranteed.
const nameFieldPanel = (): void => {
  if (!props.inputId) return
  document
    .getElementById(searchId)
    ?.closest('[data-rv-choice-panel="palette"]')
    ?.removeAttribute('aria-labelledby')
}
const paletteInput = computed(() => ({
  id: searchId,
  'aria-label': search.value,
  autocomplete: 'off',
}))

// A button is named by its label element alone, so a trigger in a field names
// itself by that label and its own content: the field and what it holds. One
// with no field names the choice and what it shows.
const triggerName = computed(() =>
  props.inputId !== undefined || props.labelledBy !== undefined
    ? undefined
    : `${heading.value}: ${shown.value}`,
)
const triggerNamedBy = computed(() => {
  if (props.inputId === undefined) return props.labelledBy
  return namedBy.value === undefined
    ? undefined
    : `${namedBy.value} ${props.inputId}`
})
// A button centres its content; a field reads from its leading edge. The value
// is one line cut with an ellipsis, so a long name never makes the field taller
// than the control beside it, and the chevron keeps the end.
//
// A field-size trigger is drawn as a field, so it also takes a field's states:
// no hover ground, since a field is not lit by the pointer passing over it, and
// the regular weight a text field's value is set in, with the placeholder muted
// as a text field's placeholder is. The library's button would otherwise draw
// both in its own medium weight and lift its ground on hover.
const placeholderShown = computed(
  () => props.triggerLabel === undefined && selected.value === undefined,
)
const triggerUI = computed(() =>
  field.value
    ? {
        base: 'cursor-pointer justify-start text-start font-normal hover:bg-default active:bg-default',
        label: placeholderShown.value ? 'text-dimmed' : undefined,
      }
    : undefined,
)
const selectedGlyph = computed(() =>
  selected.value?.icon === undefined ? undefined : glyph(selected.value.icon),
)

// The palette lists and reports its entries themselves; they are compared by
// their value, and a report is turned back into the values this surface keeps.
const paletteChosen = computed<Entry | Entry[] | undefined>(() => {
  const entries = choices.value
    .filter((option) =>
      Array.isArray(props.modelValue)
        ? props.modelValue.includes(option.value)
        : option.value === props.modelValue,
    )
    .map(item)
  return multiple.value ? entries : entries[0]
})
const choosePalette = (value: unknown): void => {
  const valueOf = (entry: unknown) => (entry as Entry | undefined)?.value
  choose(Array.isArray(value) ? value.map(valueOf) : valueOf(value))
  // A single choice is made once; a filter stays open for the next one.
  if (!multiple.value) open.value = false
}
</script>

<template>
  <UPopover
    v-model:open="open"
    :content="panelContent"
    :ui="{ content: 'rv-overlay' }"
  >
    <!-- The field's trigger is drawn as a field: its ground and edge, the value
         at the leading edge and the chevron at the end, at the field height.
         The compact trigger stands among the filter chips at their size, on the
         same outlined ground, which is the library variant nearest to them. -->
    <UButton
      v-bind="triggerId"
      :class="[
        field ? 'rv-search-select' : 'rv-search-select__trigger',
        {
          'rv-search-select__trigger--chip': !field && chip === true,
          'rv-search-select__trigger--marked':
            !field && chip === true && marked === true,
        },
      ]"
      :aria-busy="loading === true ? 'true' : undefined"
      :aria-describedby="describedBy"
      :aria-invalid="invalid === true ? 'true' : undefined"
      :aria-label="triggerName"
      :aria-labelledby="triggerNamedBy"
      :block="field"
      :color="invalid === true ? 'error' : 'neutral'"
      :disabled="unavailable || choices.length === 0"
      :leading-icon="loading === true ? undefined : selectedGlyph"
      :loading="loading === true"
      :loading-icon="workingGlyph"
      :label="shown"
      :size="field ? 'xl' : 'lg'"
      :trailing-icon="chevronGlyph"
      :ui="triggerUI"
      variant="outline"
    />
    <template #content>
      <UCommandPalette
        v-model:search-term="query"
        class="rv-search-select__palette"
        :class="{ 'rv-search-select__palette--field': field }"
        by="value"
        :fuse="paletteFuse"
        :groups="paletteGroups"
        :icon="searchGlyph"
        :input="paletteInput"
        :ui="groups ? undefined : { label: 'rv-visually-hidden' }"
        :model-value="paletteChosen"
        :multiple="multiple"
        :placeholder="search"
        :selected-icon="checkGlyph"
        :selection-behavior="multiple ? 'toggle' : 'replace'"
        @vue:mounted="nameFieldPanel"
        @vue:updated="nameFieldPanel"
        @update:model-value="choosePalette"
      >
        <template #item-leading="{ item: entry }">
          <RvIcon v-if="entry.glyph" :name="entry.glyph" />
        </template>
        <template #item-label="{ item: entry }">
          <slot name="option" :option="(entry as Entry).option!">
            {{ entry.label }}
            <span v-if="entry.mono" class="rv-mono">{{ entry.mono }}</span>
          </slot>
          <!-- Share the label's width. A trailing warning can leave less than
               a word of the adjacent label and description on each line. -->
          <span v-if="entry.warning" class="rv-search-select__warning">
            <RvIcon name="warning" /><span>{{ entry.warning }}</span>
          </span>
        </template>
        <template #empty>{{ empty }}</template>
      </UCommandPalette>
    </template>
  </UPopover>
</template>

<!-- Layout of the roots only. The field's trigger fills its column, like a
     field; the compact trigger stands at the chips' compact height, which the
     library's line box for its size falls a fraction of a pixel short of. The
     triggers and the palette are the library's own elements, and the palette
     is portalled, so this file's scope attribute reaches none of them and the
     rules are written against the facade's unique classes.

     The compact panel takes the panel measure rather than the chip's width, so
     no category is cut to a chip; the field's panel is exactly as wide as its
     field. Either is never narrower than its trigger. Its list holds as much as
     the Reka list did — the overlay height, below the search row — and never
     more than the room the positioner reports. -->
<style>
.rv-search-select {
  width: 100%;
  min-width: 0;
}

.rv-search-select__trigger {
  min-height: var(--rv-control-compact);
}

/* The chip look is written from the product's own tokens, not from the
   library's colour roles: the library resolves its roles once at the root, so a
   host cannot re-tint the trigger by setting them around it. */
.rv-search-select__trigger--chip {
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-dense);
  font-weight: inherit;
  background: var(--rv-color-surface);
  border-radius: var(--rv-radius-md);
  box-shadow: inset 0 0 0 var(--rv-border-hair) var(--rv-color-rule);
}

.rv-search-select__trigger--marked {
  color: var(--rv-color-accent-ink);
  background: var(--rv-color-accent-quiet);
}

/* A trigger that cannot be used now is flat, dimmer and drawn with the faint
   rule, as an unavailable button is; the library only lowers its opacity a
   quarter. Both sizes, the field's and the compact one. */
.rv-search-select:disabled,
.rv-search-select__trigger:disabled {
  color: var(--rv-color-ink-disabled);
  background: transparent;
  box-shadow: var(--rv-edge-disabled);
  opacity: 1;
  cursor: not-allowed;
}

.rv-search-select__palette {
  width: var(--rv-panel-width);
  /* stylelint-disable custom-property-pattern -- Reka measures the trigger and the room. */
  min-width: var(--reka-popover-trigger-width);
  max-width: calc(100vw - var(--rv-space-4));
  max-height: min(
    calc(var(--rv-overlay-height) + var(--rv-space-12)),
    var(--reka-popover-content-available-height, var(--rv-overlay-height))
  );
}

/* The search sits against the panel's own edges and the panel clips what
   reaches past them, so its ring is drawn inside the field instead of outside. */
.rv-search-select__palette input:focus-visible {
  outline-offset: calc(-1 * var(--rv-border-mark));
}

.rv-search-select__palette--field {
  width: var(--reka-popover-trigger-width);
  /* stylelint-enable custom-property-pattern */
}

.rv-search-select__palette [data-slot='itemDescription'],
.rv-search-select__palette [data-slot='itemLabel'] {
  white-space: normal;
  overflow-wrap: anywhere;
}

.rv-search-select__warning {
  display: flex;
  align-items: flex-start;
  gap: var(--rv-space-1);
  overflow-wrap: anywhere;
  font-weight: 600;
}

/* The highlighted row has a raised background. Muted text falls below
   4.5:1 on it, including the custom labels supplied through the option slot. */
.rv-search-select__palette
  [data-slot='item']:not([data-disabled])
  [data-slot='itemLabel'],
.rv-search-select__palette
  [data-highlighted]:not([data-disabled])
  [data-slot='itemDescription'] {
  color: var(--rv-color-ink);
}
</style>
