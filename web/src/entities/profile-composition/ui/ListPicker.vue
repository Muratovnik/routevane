<script setup lang="ts">
import RvTable from '@/shared/ui/RvTable.vue'
import { useWorkspaceInspection } from '@/shared/model/useWorkspacePane'
import { useSortable } from '@vueuse/integrations/useSortable'
import {
  computed,
  nextTick,
  onMounted,
  ref,
  useId,
  useTemplateRef,
  watch,
} from 'vue'

import {
  applyDefaultPriority,
  overlapListIDs,
  resolvedComposition,
  listIdentityLabels,
  listIncluded,
  setCompositionCategoryReference,
  toggleCompositionList,
} from '@/entities/profile-composition/model/composition'
import type {
  CategoryDetail,
  ListDetail,
  ProfileComposition,
  TargetForecast,
} from '../model/types'
import { useLocale } from '@/shared/i18n/useLocale'
import type { MenuItem } from '@/shared/ui/types'
import { useTableDragGeometry } from '@/shared/model/useTableDragGeometry'
import RvButton from '@/shared/ui/RvButton.vue'
import RvIcon from '@/shared/ui/RvIcon.vue'
import RvMenu from '@/shared/ui/RvMenu.vue'
import RvStateNotice from '@/shared/ui/RvStateNotice.vue'
import RvPriorityHandle from '@/shared/ui/RvPriorityHandle.vue'
import RvInfoTip from '@/shared/ui/RvInfoTip.vue'
import CategoryFilters from './CategoryFilters.vue'
import { matchesCategories } from '../model/categoryFilter'
import CategoryLabel from './CategoryLabel.vue'

import ListDetailDialog from './ListDetailDialog.vue'

const inspectWorkspace = useWorkspaceInspection()
const props = defineProps<{
  initialList?: string
  initialSelectedOnly?: boolean
  initialPriority?: string[]
  fill?: boolean
  modelValue: ProfileComposition
  lists: ListDetail[]
  categories: CategoryDetail[]
  disabled?: boolean
  forecast?: TargetForecast | null
  forecastPending?: boolean
  refreshing?: boolean
  forecastFailure?: string
  overlapUnavailable?: boolean
  overlapUnavailableLabel?: string
  retryable?: boolean
  listLimitReached?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: ProfileComposition]
  reorder: [ids: string[]]
  refresh: []
  retry: []
}>()

const { formatNumber, t, tc, tor } = useLocale()
const query = ref('')
const categoryFilter = ref<string[]>([])
const activeListID = ref('')
const selectedOnly = ref(props.initialSelectedOnly === true)

const listsByID = computed(
  () => new Map(props.lists.map((list) => [list.id, list])),
)
const listLabels = computed(() => listIdentityLabels(props.lists))
const resolved = computed(() =>
  resolvedComposition(props.modelValue, props.categories),
)
const resolvedSet = computed(() => new Set(resolved.value))
const categoryByID = computed(
  () => new Map(props.categories.map((category) => [category.id, category])),
)
// A vanished chip can no longer be turned off. Keep the remaining filters,
// including the synthetic uncategorized choice, independent of membership.
watch(categoryByID, (available) => {
  categoryFilter.value = categoryFilter.value.filter(
    (id) => id === 'rv:uncategorized' || available.has(id),
  )
})
const missingCategory = computed(() =>
  props.modelValue.categories.find((id) => !categoryByID.value.has(id)),
)
const dropMissingCategory = (): void => {
  const id = missingCategory.value
  if (!id || props.disabled) return
  categoryFilter.value = categoryFilter.value.filter((value) => value !== id)
  updateSelection(
    setCompositionCategoryReference(
      props.modelValue,
      props.categories,
      id,
      false,
    ),
  )
}
const selectedCategory = computed(() =>
  categoryFilter.value.length === 1
    ? (categoryByID.value.get(categoryFilter.value[0]!) ?? null)
    : null,
)
const followsSelectedCategory = computed(
  () =>
    selectedCategory.value !== null &&
    props.modelValue.categories.includes(selectedCategory.value.id),
)

const allRows = computed<ListDetail[]>(() => {
  const rows = [...props.lists]
  for (const id of resolved.value) {
    if (!listsByID.value.has(id)) rows.push({ categories: [], id, title: id })
  }
  return rows
})

const visibleRows = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  return allRows.value.filter((list) => {
    const categories = listCategories(list)
    const inCategory = matchesCategories(
      list.id,
      categoryFilter.value,
      props.categories,
    )
    if (!inCategory) return false
    if (selectedOnly.value && !shownWhileSelected.value.has(list.id))
      return false
    if (needle === '') return true
    return [
      list.id,
      list.title,
      ...categories.map((category) => categoryLabel(category)),
    ].some((value) => value.toLocaleLowerCase().includes(needle))
  })
})

// What the in-profile filter shows: the rows selected when it was pressed and
// every row selected since. A row the operator takes out while it is on stays
// where it is, unchecked, until the filter is pressed again — selection never
// moves a row, and a row does not vanish from under the pointer either.
const shownWhileSelected = ref(new Set<string>())
watch(
  [selectedOnly, resolved],
  ([on, ids], [wasOn]) => {
    shownWhileSelected.value =
      on && wasOn === true
        ? new Set([...shownWhileSelected.value, ...ids])
        : new Set(ids)
  },
  { immediate: true },
)

// Membership never sorts the catalog. Discarding a draft restores the saved
// priority and all its rows together, including ones hidden by the filter.
const rowOrder = ref<string[]>([])
const orderRevision = ref(0)
const resetOrder = (): void => {
  orderRevision.value += 1
}
watch(
  [allRows, orderRevision, () => props.initialPriority?.join('\0')],
  ([rows, revision, seed], [, previousRevision, previousSeed]) => {
    const catalogOrder = [
      ...new Set(props.categories.flatMap((category) => category.lists)),
    ]
    const rank = new Map(catalogOrder.map((id, index) => [id, index]))
    const ids = rows
      .map((row) => row.id)
      .sort(
        (a, b) =>
          (rank.get(a) ?? catalogOrder.length) -
          (rank.get(b) ?? catalogOrder.length),
      )
    const reset =
      revision !== previousRevision ||
      seed !== previousSeed ||
      rowOrder.value.length === 0
    // A stored priority precedes additions. Legacy profiles keep catalog slots.
    const initial =
      props.initialPriority ??
      (props.modelValue.priority?.length ? resolved.value : [])
    const remaining = new Set(ids)
    const ranked = (reset ? initial : rowOrder.value).filter((id) =>
      remaining.delete(id),
    )
    // Live categories can include an existing row without a checkbox event.
    // Keep unchecked slots, but show selected rows in the resolved priority.
    let index = 0
    rowOrder.value = [...ranked, ...remaining].map((id) =>
      resolvedSet.value.has(id) ? resolved.value[index++]! : id,
    )
  },
  { immediate: true },
)
const tableBody = useTemplateRef<HTMLElement>('tableBody')
// A list handed over by the library may be far below the fold. Move only
// the table's own viewport once, leaving the page and keyboard untouched.
onMounted(() => {
  const id = props.initialList
  if (!id || !resolvedSet.value.has(id)) return
  const body = tableBody.value
  const frame = body?.closest('table')?.parentElement
  const row = body?.children[visibleOrder.value.indexOf(id)]
  if (!frame || !row) return
  const bounds = frame.getBoundingClientRect()
  const rect = row.getBoundingClientRect()
  if (rect.bottom > bounds.bottom)
    frame.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2
})
// The full table owns the order, including unchecked and filtered rows.
// Forecasts and saves use just the selected rows in that same order.
const updateSelection = (next: ProfileComposition): void => {
  emit(
    'update:modelValue',
    applyDefaultPriority(next, props.categories, rowOrder.value),
  )
}
const placeBeside = (id: string, target: string, after: boolean): void => {
  const order = rowOrder.value.filter((row) => row !== id)
  order.splice(order.indexOf(target) + (after ? 1 : 0), 0, id)
  rowOrder.value = order
  emit(
    'reorder',
    order.filter((row) => resolvedSet.value.has(row)),
  )
}

let draggedID = ''
const visibleOrder = computed({
  get: () => {
    const visible = new Set(visibleRows.value.map((row) => row.id))
    return rowOrder.value.filter((id) => visible.has(id))
  },
  set: (ids: string[]) => {
    if (props.disabled || !resolvedSet.value.has(draggedID)) return
    const selected = ids.filter((id) => resolvedSet.value.has(id))
    const movedIndex = selected.indexOf(draggedID)
    if (movedIndex < 0) return
    const next = selected[movedIndex + 1]
    const previous = selected[movedIndex - 1]
    if (next !== undefined) placeBeside(draggedID, next, false)
    else if (previous !== undefined) placeBeside(draggedID, previous, true)
  },
})
const orderedRows = computed(() => {
  const rows = new Map(allRows.value.map((row) => [row.id, row]))
  return visibleOrder.value.map((id) => rows.get(id)!)
})
const sortable = useSortable(tableBody, visibleOrder, {
  animation: 200,
  disabled: props.disabled,
  fallbackOnBody: true,
  fallbackTolerance: 3,
  forceFallback: true,
  handle: '.picker__handle:not(:disabled)',
  filter: '.picker__handle:disabled',
  preventOnFilter: false,
  ...useTableDragGeometry(),
  watchElement: true,
  onStart: (event) => {
    draggedID = event.item.dataset.id ?? ''
  },
})
watch(
  () => props.disabled,
  (disabled) => sortable.option('disabled', Boolean(disabled)),
  { flush: 'sync' },
)

const movePriority = (id: string, offset: number): void => {
  if (props.disabled) return
  const from = resolved.value.indexOf(id)
  const target = resolved.value[from + offset]
  if (from < 0 || target === undefined || offset === 0) return
  placeBeside(id, target, offset > 0)
}

// What a table with no row says depends on what hides the rows: a query names
// itself, and so does a filter that was pressed. Only a query the operator typed
// can be quoted back.
const emptyMessage = computed(() => {
  const typed = query.value.trim()
  if (typed !== '') return t('create.noMatches', { query: typed })
  if (selectedOnly.value)
    return t(
      resolved.value.length === 0
        ? 'listPicker.empty.selected'
        : 'listPicker.empty.hidden',
    )
  if (categoryFilter.value.length > 0) return t('listPicker.empty.category')
  return t('listPicker.empty.none')
})

const futureLabel = computed(() =>
  t(
    followsSelectedCategory.value
      ? 'listPicker.future.auto'
      : 'listPicker.future.manual',
  ),
)

// The menu states the live reference's two answers. A mark stands on the one in
// force, and the names of both start on one line because the panel keeps the
// glyph column for the item that has none.
const futureItems = computed<MenuItem[]>(() => [
  {
    icon: followsSelectedCategory.value ? 'check' : undefined,
    key: 'auto',
    label: t(
      followsSelectedCategory.value
        ? 'listPicker.future.auto'
        : 'listPicker.future.enable',
    ),
  },
  {
    icon: followsSelectedCategory.value ? undefined : 'check',
    key: 'manual',
    label: t(
      followsSelectedCategory.value
        ? 'listPicker.future.disable'
        : 'listPicker.future.manual',
    ),
  },
])

const overlapMessage = computed(() => {
  if (resolved.value.length === 0 || props.listLimitReached) return ''
  if (resolved.value.length === 1) {
    if (props.overlapUnavailable) return ''
    if (props.forecastPending) return t('listPicker.rules.pending')
    return props.forecastFailure ?? ''
  }
  if (props.overlapUnavailable)
    return props.overlapUnavailableLabel ?? t('listPicker.overlap.unavailable')
  if (props.forecastPending) return t('listPicker.overlap.pending')
  if (props.forecastFailure) return props.forecastFailure
  if (props.forecast?.incompleteLists?.length) return ''
  return resolved.value.some((id) => overlapTitles(id) === null)
    ? t('listPicker.overlap.unknown')
    : ''
})
const activeList = computed(
  () => listsByID.value.get(activeListID.value) ?? null,
)
const ruleCounts = computed(
  () =>
    new Map(
      (props.forecastPending ? [] : (props.forecast?.perList ?? []))
        .filter((row) => resolvedSet.value.has(row.listID))
        .map((row) => [row.listID, row.rules]),
    ),
)

const categoryLabel = (category: CategoryDetail): string =>
  tor(`category.${category.id}`, category.title)

const listCategories = (list: ListDetail): CategoryDetail[] =>
  props.categories.filter((category) => category.lists.includes(list.id))

const categoryNames = (list: ListDetail): string => {
  const categories = listCategories(list)
  return categories.length === 0
    ? t('listPicker.other')
    : categories.map(categoryLabel).join(', ')
}

const included = (listID: string): boolean => resolvedSet.value.has(listID)

const visibleSelected = computed(
  () => orderedRows.value.filter((row) => included(row.id)).length,
)
const allVisibleSelected = computed(
  () =>
    orderedRows.value.length > 0 &&
    visibleSelected.value === orderedRows.value.length,
)
const toggleVisible = (): void => {
  if (props.disabled) return
  const select = !allVisibleSelected.value
  let next = props.modelValue
  for (const row of orderedRows.value) {
    if (listIncluded(next, props.categories, row.id) !== select)
      next = toggleCompositionList(next, props.categories, row.id)
  }
  updateSelection(next)
}

const toggleList = (listID: string): void => {
  updateSelection(
    toggleCompositionList(props.modelValue, props.categories, listID),
  )
}

const toggleCategoryReference = (follow: boolean): void => {
  const category = selectedCategory.value
  if (
    props.disabled ||
    category === null ||
    followsSelectedCategory.value === follow
  )
    return
  updateSelection(
    setCompositionCategoryReference(
      props.modelValue,
      props.categories,
      category.id,
      follow,
    ),
  )
}

const openList = (listID: string): void => {
  inspectWorkspace(true, () => {
    activeListID.value = listID
  })
}

const closeList = (): void => {
  inspectWorkspace(false, () => {
    activeListID.value = ''
  })
}

const onDialogInclude = (add: boolean): void => {
  const list = activeList.value
  if (list === null || included(list.id) === add) return
  toggleList(list.id)
}

const overlapCount = (listID: string): string =>
  formatNumber(overlapTitles(listID)?.length ?? 0)

const ruleLabel = (listID: string): string => {
  const count = ruleCounts.value.get(listID)
  if (count !== undefined) return tc('create.forecast.rules', count)
  const pending = props.forecastPending && resolvedSet.value.has(listID)
  return t(pending ? 'listPicker.rules.pending' : 'listPicker.rules.unknown')
}

const overlapTitles = (listID: string): string[] | null => {
  if (
    !resolvedSet.value.has(listID) ||
    props.forecastPending ||
    props.forecastFailure ||
    props.overlapUnavailable
  )
    return null
  const ids = overlapListIDs(props.forecast, listID)
  if (ids === null) return null
  return ids
    .filter((id) => resolvedSet.value.has(id))
    .map((id) => listLabels.value.get(id) ?? id)
}

const listLabel = (listID: string): string =>
  listLabels.value.get(listID) ?? listID

// Validation can land here with every row hidden by the current filters.
const showAllID = useId()
const focus = (): void => {
  const first = tableBody.value?.querySelector<HTMLInputElement>(
    'input[type="checkbox"]',
  )
  const target = first ?? document.getElementById(showAllID)
  target?.focus()
}
const showAll = async (): Promise<void> => {
  query.value = ''
  categoryFilter.value = []
  selectedOnly.value = false
  await nextTick()
  focus()
}
defineExpose({ focus, resetOrder })
</script>

<template>
  <div
    class="picker"
    :class="{ 'picker--disabled': disabled, 'picker--fill': fill }"
  >
    <div class="picker__controls">
      <RvStateNotice
        v-if="missingCategory"
        live
        tone="warning"
        :title="
          t('listPicker.categoryMissing', {
            category: tor(`category.${missingCategory}`, missingCategory),
          })
        "
      >
        <template #action>
          <RvButton
            size="compact"
            :disabled="disabled"
            @click="dropMissingCategory"
          >
            {{ t('listPicker.dropMissingCategory') }}
          </RvButton>
        </template>
      </RvStateNotice>
      <CategoryFilters
        v-model="categoryFilter"
        v-model:query="query"
        v-model:selected-only="selectedOnly"
        :categories="categories"
        :lists="lists"
        :disabled="disabled"
        :selected-count="resolved.length"
      />
      <div class="picker__summary">
        <!-- A refresh states its progress by turning its own glyph, so the
             control keeps the width it had at rest and the count beside it
             does not move.

             It names the lists, because that is what it acts on: this reads
             their sources again so the rules and overlaps below are current.
             Rebuilding the profile's files is a different act, named for the
             files, and it lives on the profile rather than on this table. -->
        <RvButton
          size="compact"
          :aria-busy="refreshing ? 'true' : undefined"
          :disabled="
            disabled || refreshing || listLimitReached || resolved.length === 0
          "
          @click="emit('refresh')"
        >
          <RvIcon name="refresh" :spin="refreshing" />
          {{ t('listPicker.refresh') }}
        </RvButton>
        <RvMenu
          v-if="selectedCategory"
          :disabled="disabled"
          :label="
            t('listPicker.follow', {
              category: categoryLabel(selectedCategory),
              mode: futureLabel,
            })
          "
          :trigger-text="futureLabel"
          :items="futureItems"
          @select="toggleCategoryReference($event === 'auto')"
        />
        <div class="picker__forecast-status" role="status">
          <span>{{ overlapMessage }}</span>
          <span
            v-if="
              forecast?.incompleteLists?.length &&
              !forecastPending &&
              !forecastFailure
            "
            class="picker__partial"
          >
            {{ t('forecast.partial.target') }}
            <RvInfoTip
              :label="t('forecast.partial.missing')"
              :text="t('forecast.partial.explanation')"
              :items="forecast.incompleteLists.map(listLabel)"
            />
          </span>
          <RvButton
            v-if="
              overlapMessage !== '' &&
              !overlapUnavailable &&
              !forecastPending &&
              retryable
            "
            size="compact"
            @click="emit('retry')"
            >{{ t('forecast.recalculate') }}</RvButton
          >
        </div>
      </div>
    </div>
    <!-- A held draft disables every row control. Keep its scroll frame
         reachable as one named keyboard stop until editing resumes. -->
    <RvTable
      class="picker__table-frame"
      data-testid="rv-list-picker-frame"
      :role="disabled ? 'region' : undefined"
      :aria-label="disabled ? t('create.lists') : undefined"
      :tabindex="disabled ? 0 : undefined"
      dense
      sticky-header
    >
      <thead>
        <tr>
          <th class="picker__priority-column" scope="col">
            <span class="rv-visually-hidden">{{
              t('listPicker.column.priority')
            }}</span>
          </th>
          <th class="picker__choice-heading" scope="col">
            <input
              type="checkbox"
              class="picker__checkbox"
              :checked="allVisibleSelected"
              :indeterminate="visibleSelected > 0 && !allVisibleSelected"
              :disabled="disabled || orderedRows.length === 0"
              :aria-label="t('listPicker.selectVisible')"
              @change="toggleVisible"
            />
          </th>
          <th scope="col">
            {{ t('listPicker.column.list')
            }}<span class="picker__mobile-rules">{{
              t('listPicker.column.rules')
            }}</span>
          </th>
          <th class="picker__category-column" scope="col">
            {{ t('listPicker.column.category') }}
          </th>
          <th class="picker__rules-column" scope="col">
            {{ t('listPicker.column.rules') }}
          </th>
          <th class="picker__overlaps-column" scope="col">
            <span class="picker__column-label">
              {{ t('listPicker.column.overlaps') }}
              <RvInfoTip
                :label="t('listPicker.overlap.about')"
                :text="t('listPicker.overlap.legend')"
              />
            </span>
          </th>
          <th class="picker__action-heading" scope="col">
            <span class="rv-visually-hidden">{{
              t('listPicker.column.open')
            }}</span>
          </th>
        </tr>
      </thead>
      <tbody ref="tableBody">
        <tr
          v-for="list in orderedRows"
          :key="list.id"
          :data-id="list.id"
          :data-priority="
            included(list.id) ? resolved.indexOf(list.id) + 1 : undefined
          "
          class="picker__row"
          :class="{
            'picker__row--selected': included(list.id),
            'picker__row--inspected': activeListID === list.id,
          }"
        >
          <td class="picker__priority-column">
            <RvPriorityHandle
              class="picker__handle"
              :disabled="disabled || !included(list.id)"
              :index="resolved.indexOf(list.id)"
              :count="resolved.length"
              :label="
                t(
                  included(list.id)
                    ? 'profile.priority.move.aria'
                    : 'profile.priority.unselected',
                  {
                    list: listLabel(list.id),
                    position: resolved.indexOf(list.id) + 1,
                    total: resolved.length,
                  },
                )
              "
              @move="movePriority(list.id, $event)"
            />
          </td>
          <td>
            <input
              :aria-label="
                t(
                  included(list.id)
                    ? 'listPicker.exclude.aria'
                    : 'listPicker.include.aria',
                  {
                    list: listLabel(list.id),
                  },
                )
              "
              :checked="included(list.id)"
              class="picker__checkbox"
              :disabled="disabled"
              type="checkbox"
              :value="list.id"
              @change="toggleList(list.id)"
            />
          </td>
          <th scope="row">
            <strong class="picker__name">{{ listLabel(list.id) }}</strong>
            <span class="picker__mobile-rules">
              <span aria-hidden="true">{{
                ruleCounts.has(list.id)
                  ? formatNumber(ruleCounts.get(list.id)!)
                  : '—'
              }}</span>
              <span class="rv-visually-hidden">{{ ruleLabel(list.id) }}</span>
            </span>
            <span class="picker__mobile-meta">{{ categoryNames(list) }}</span>
            <span
              v-for="title in overlapTitles(list.id) ?? []"
              :key="`mobile-${list.id}-${title}`"
              class="picker__tag picker__tag--mobile"
            >
              {{ t('listPicker.overlap.tag', { list: title }) }}
            </span>
          </th>
          <td class="picker__category-column">
            <CategoryLabel
              v-for="category in listCategories(list)"
              :id="category.id"
              :key="category.id"
              :label="categoryLabel(category)"
            />
            <span v-if="listCategories(list).length === 0">{{
              t('listPicker.other')
            }}</span>
          </td>
          <td
            class="picker__rules-column"
            :aria-label="ruleLabel(list.id)"
            :title="ruleLabel(list.id)"
          >
            {{
              ruleCounts.has(list.id)
                ? formatNumber(ruleCounts.get(list.id)!)
                : '—'
            }}
          </td>
          <td class="picker__overlaps-column">
            <RvInfoTip
              v-if="(overlapTitles(list.id)?.length ?? 0) > 0"
              numeric
              :label="
                t('listPicker.overlap.counted', {
                  count: overlapCount(list.id),
                  list: overlapTitles(list.id)?.join(', ') ?? '',
                })
              "
              :text="
                t(
                  forecast?.incompleteLists?.length
                    ? 'forecast.partial.found'
                    : 'listPicker.overlap.heading',
                )
              "
              :items="overlapTitles(list.id) ?? []"
              >{{ overlapCount(list.id) }}</RvInfoTip
            >
            <span
              v-if="!included(list.id) || overlapTitles(list.id) === null"
              class="picker__unknown"
            >
              <span aria-hidden="true">—</span>
              <span class="rv-visually-hidden">
                {{
                  overlapUnavailable && overlapUnavailableLabel
                    ? overlapUnavailableLabel
                    : t(
                        overlapUnavailable
                          ? 'listPicker.overlap.unavailable'
                          : forecastPending
                            ? 'listPicker.overlap.pending'
                            : 'listPicker.overlap.unknown',
                      )
                }}
              </span>
            </span>
            <span
              v-else-if="overlapTitles(list.id)?.length === 0"
              class="picker__unknown"
            >
              {{
                forecast?.incompleteLists?.length ? '—' : overlapCount(list.id)
              }}
            </span>
          </td>
          <td>
            <button
              :aria-label="
                t('listDetail.open.aria', {
                  list: listLabel(list.id),
                })
              "
              class="picker__open"
              :disabled="disabled"
              type="button"
              @click="openList(list.id)"
            >
              <RvIcon name="chevron" />
            </button>
          </td>
        </tr>
      </tbody>

      <template #after>
        <div v-if="orderedRows.length === 0" class="picker__empty">
          <span>{{ emptyMessage }}</span>
          <RvButton
            v-if="allRows.length > 0"
            :id="showAllID"
            size="compact"
            :disabled="disabled"
            @click="showAll"
          >
            {{ t('listPicker.showAll') }}
          </RvButton>
        </div>
      </template>
    </RvTable>

    <ListDetailDialog
      :disabled="disabled"
      :included="activeList === null ? false : included(activeList.id)"
      mode="compose"
      :list="activeList"
      @close="closeList"
      @include="onDialogInclude"
    />
  </div>
</template>

<style scoped>
.picker {
  display: grid;
  gap: var(--rv-space-3);
  min-width: 0;
  container-type: inline-size;
  position: relative;
}

.picker__table-frame {
  position: relative;
  min-width: 0;
  min-height: var(--rv-picker-height);
  max-height: var(--rv-picker-height);
  overflow: auto;

  --rv-table-layout: fixed;
}

.picker__table-frame .picker__choice-heading,
.picker__table-frame .picker__action-heading,
.picker__row > td:nth-child(2),
.picker__row > td:last-child {
  width: var(--rv-table-action-width);
  padding-inline: var(--rv-space-2);
}

.picker__table-frame thead th {
  color: var(--rv-color-ink-muted);
  font-weight: 600;
  white-space: nowrap;
}

.picker__row--selected {
  background: var(--rv-color-surface-muted);
}

.picker:not(.picker--disabled) .picker__row:hover {
  background: var(--rv-color-surface-hover);
}

.picker__row th[scope='row'] {
  min-width: var(--rv-picker-name-width);
  font-weight: 600;
  overflow-wrap: anywhere;
}

/* The row whose card is open takes the shared hover ground and a heavier name:
   an edge stripe is not part of this surface, and a ground alone would not tell
   a reader who cannot see it. */
.picker__row--inspected {
  background: var(--rv-color-surface-hover);
}

.picker__name {
  display: block;
  font-weight: 400;
}

.picker__row--inspected .picker__name {
  font-weight: 700;
}

.picker__table-frame th:nth-child(3) {
  width: var(--rv-catalog-name-column);
}

.picker__category-column {
  color: var(--rv-color-ink-muted);
}

.picker__rules-column {
  width: var(--rv-picker-rule-width);
  color: var(--rv-color-ink-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.picker__overlaps-column {
  width: var(--rv-picker-overlap-width);
}

.picker__column-label {
  display: inline-flex;
  align-items: center;
  gap: var(--rv-space-1);
}

.picker__tag {
  display: inline-flex;
  margin: var(--rv-space-1) var(--rv-space-1) var(--rv-space-1) 0;
  padding: var(--rv-space-1) var(--rv-space-2);
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-meta);
  background: var(--rv-color-surface-selected);
  border: var(--rv-border-hair) solid var(--rv-color-rule);
  border-radius: var(--rv-radius-lg);
}

.picker__tag--mobile,
.picker__mobile-rules,
.picker__mobile-meta {
  display: none;
}

.picker__unknown {
  color: var(--rv-color-ink-tertiary);
  font-variant-numeric: tabular-nums;
}

.picker__checkbox {
  display: block;
  color-scheme: var(--rv-native-color-scheme);
  width: var(--rv-control-choice);
  height: var(--rv-control-choice);
  margin: 0;
  accent-color: var(--rv-color-accent);
}

.picker__open {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--rv-control-compact);
  height: var(--rv-control-compact);
  padding: 0;
  color: var(--rv-color-ink-muted);
  font: inherit;
  background: transparent;
  border: 0;
  border-radius: var(--rv-radius-sm);
  cursor: pointer;
}

.picker__open .rv-icon {
  transform: rotate(-90deg);
}

.picker__open:disabled {
  cursor: not-allowed;
  color: var(--rv-color-ink-disabled);
}

.picker__open:focus-visible,
.picker__checkbox:focus-visible {
  outline: var(--rv-border-mark) solid var(--rv-color-focus);
  outline-offset: var(--rv-border-hair);
}

.picker__open:hover:not(:disabled) {
  color: var(--rv-color-ink);
  background: var(--rv-color-surface-hover);
}

.picker__empty {
  display: grid;
  justify-items: center;
  gap: var(--rv-space-3);
  padding: var(--rv-space-8) var(--rv-space-4);
  color: var(--rv-color-ink-muted);
  text-align: center;
  overflow-wrap: anywhere;
}

@container (width <= 42rem) {
  .picker__table-frame {
    --rv-table-layout: auto;
  }

  .picker__category-column {
    display: none;
  }

  .picker__mobile-meta {
    display: block;
    color: var(--rv-color-ink-tertiary);
    font-weight: 400;
    font-size: var(--rv-text-meta);
  }
}

@container (width <= 26rem) {
  .picker__table-frame th:nth-child(3) {
    width: auto;
  }

  .picker__rules-column {
    display: none;
  }

  .picker__mobile-rules {
    display: block;
    float: inline-end;
    margin-inline-start: var(--rv-space-2);
    color: var(--rv-color-ink-muted);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
  }

  .picker__name {
    display: inline;
  }

  .picker__mobile-meta {
    clear: both;
  }

  .picker__overlaps-column {
    display: none;
  }

  .picker__tag--mobile {
    display: inline-flex;
  }

  .picker__table-frame {
    position: relative;
    min-height: var(--rv-picker-mobile-height);
    max-height: var(--rv-picker-mobile-height);
  }

  .picker__row th[scope='row'] {
    min-width: 0;
  }
}

.picker__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--rv-space-2) var(--rv-space-4);
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-meta);
}

.picker__forecast-status {
  flex: 1 1 var(--rv-composer-field-width);
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--rv-space-3);
  min-height: var(--rv-control-touch);
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-meta);
}

.picker__table-frame .picker__priority-column {
  width: var(--rv-picker-priority-width);
  padding-inline: var(--rv-space-1);
}

.picker__row.sortable-ghost {
  opacity: var(--rv-drag-ghost-opacity);
}

.picker__controls {
  display: grid;
  gap: var(--rv-space-3);
  min-width: 0;
}

.picker--fill {
  /* A stacking host may restore a bounded natural-height table. */
  height: var(--rv-picker-fill-height);
  min-height: 0;
  grid-template-rows: auto minmax(0, 1fr);
}

.picker--fill .picker__table-frame {
  min-height: var(--rv-picker-fill-min);
  max-height: var(--rv-picker-fill-max);
}

@media (width <= 64rem), (height <= 36rem) {
  .picker--fill {
    height: auto;
  }

  .picker--fill .picker__table-frame {
    min-height: var(--rv-picker-mobile-height);
    max-height: var(--rv-picker-mobile-height);
  }
}

/* The fallback is portalled outside its table; retain table column geometry. */
.picker__row.sortable-fallback {
  display: table;
  table-layout: fixed;
  border-collapse: collapse;
  background: var(--rv-color-surface-muted);
}

.picker__partial {
  display: inline-flex;
  align-items: center;
  gap: var(--rv-space-1);
}
</style>
