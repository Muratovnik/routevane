<script setup lang="ts">
import RvTable from '@/shared/ui/RvTable.vue'
import RvPageHeader from '@/shared/ui/RvPageHeader.vue'
import { useWorkspaceInspection } from '@/shared/model/useWorkspacePane'
import { useNow, useMounted } from '@vueuse/core'
import { useSortable } from '@vueuse/integrations/useSortable'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from 'vue'

import CategoryFilters from '@/entities/profile-composition/ui/CategoryFilters.vue'
import { matchesCategories } from '@/entities/profile-composition/model/categoryFilter'
import { useFreshnessText } from '@/entities/profile-composition/model/freshness'
import { useLibraryCapacityLabel } from '@/entities/profile-composition/model/libraryCapacity'
import CategoryLabel from '@/entities/profile-composition/ui/CategoryLabel.vue'
import ListDetailDialog from '@/entities/profile-composition/ui/ListDetailDialog.vue'
import { useLists, type LibraryRefusal } from '@/features/lists/model/useLists'
import InUseRefusal from '@/features/lists/ui/InUseRefusal.vue'
import ListSheet from '@/features/lists/ui/ListSheet.vue'
import type {
  CategoryDetail,
  CategoryLists,
  ListDetail,
} from '@/shared/api/catalog'
import type { FailureKind } from '@/shared/api/http'
import { useLocale } from '@/shared/i18n/useLocale'
import { libraryPageHash, parseLibraryPageHash } from '@/shared/lib/listsHash'
import type { ChoiceOption, MenuItem, SegmentOption } from '@/shared/ui/types'
import { usePageGuard } from '@/shared/model/usePageGuard'
import RvPriorityHandle from '@/shared/ui/RvPriorityHandle.vue'
import { useNotify } from '@/shared/model/useNotify'
import { useTableDragGeometry } from '@/shared/model/useTableDragGeometry'
import RvButton from '@/shared/ui/RvButton.vue'
import RvConfirmDialog from '@/shared/ui/RvConfirmDialog.vue'
import RvDialog from '@/shared/ui/RvDialog.vue'
import RvField from '@/shared/ui/RvField.vue'
import RvIcon from '@/shared/ui/RvIcon.vue'
import RvMenu from '@/shared/ui/RvMenu.vue'
import RvSegmented from '@/shared/ui/RvSegmented.vue'
import RvStateNotice from '@/shared/ui/RvStateNotice.vue'
import RvStatus from '@/shared/ui/RvStatus.vue'
import RvTextInput from '@/shared/ui/RvTextInput.vue'

/**
 * «Списки»: the flow that curates the catalog (ADR 0029).
 *
 * Everything global lives here — what a category holds, what a list holds,
 * where its entries come from, and whether either exists at all — so that
 * composing a route can write nothing but the route. The catalog table also
 * owns the default order; membership and content edits remain library actions.
 */
const inspectWorkspace = useWorkspaceInspection()
const { t, tc, tor } = useLocale()
const { dismiss, notices, notify } = useNotify()
const mounted = useMounted()
const library = useLists()
const route = useRoute()
const router = useRouter()

// The row for lists no category claims. Unlike the composer's, it is always
// drawn: it is where a detached list goes, so it is a place rather than a
// leftover.
const UNCATEGORIZED_ID = 'rv:uncategorized'

type CategoryRow = {
  id: string
  label: string
  // The category this row stands for, or null for the computed last row.
  category: CategoryDetail | null
  members: ListDetail[]
}

const activeCategoryIDs = ref<string[]>([])
const activeCategoryID = computed(() =>
  activeCategoryIDs.value.length === 1 ? activeCategoryIDs.value[0]! : '',
)
const activeListID = ref('')
const categoriesOpen = ref(false)
const query = ref('')

const categoryForm = ref<'closed' | 'create' | 'rename'>('closed')
const categorySubject = ref<CategoryDetail | null>(null)
const categoryTitle = ref('')
const categoryTitleTouched = ref(false)
// A category created while the catalog is stale cannot be selected from the
// retained copy. Keep its server identity until a successful GET confirms that
// the row exists, then complete the selection.
const pendingCategoryID = ref('')
const listSheetOpen = ref(false)
const listSheetError = ref('')
const pendingCreatedListID = ref('')
const removingCategory = ref(false)
const categoryLists = ref<CategoryLists>('detach')
const removingList = ref<ListDetail | null>(null)
const priorityDraft = ref<string[]>([])
const priorityError = ref('')

// The control speaks in strings; only the two answers the request has are
// admitted back, so an unexpected value never reaches the endpoint.
const chosenDisposition = computed<string>({
  get: () => categoryLists.value,
  set: (value) => {
    categoryLists.value = value === 'delete' ? 'delete' : 'detach'
  },
})

const listsByID = computed(
  () => new Map(library.lists.value.map((list) => [list.id, list])),
)

const uncategorized = computed(() => {
  const claimed = new Set(
    library.categories.value.flatMap((category) => category.lists),
  )
  return library.lists.value.filter((list) => !claimed.has(list.id))
})

const rows = computed<CategoryRow[]>(() => [
  ...library.categories.value.map((category) => ({
    category,
    id: category.id,
    label: tor(`category.${category.id}`, category.title),
    members: category.lists
      .map((id) => listsByID.value.get(id))
      .filter((list): list is ListDetail => list !== undefined),
  })),
  {
    category: null,
    id: UNCATEGORIZED_ID,
    label: t('listPicker.other'),
    members: uncategorized.value,
  },
])

const activeRow = computed<CategoryRow | null>(
  () => rows.value.find((entry) => entry.id === activeCategoryID.value) ?? null,
)

const activeList = computed(
  () => listsByID.value.get(activeListID.value) ?? null,
)

// A refusal belongs to the act that caused it: while a confirmation is open it
// is stated there, because that is where the operator is standing.
const confirming = computed(
  () => removingCategory.value || removingList.value !== null,
)
const paneRefusal = computed(() =>
  confirming.value || listSheetOpen.value || categoryForm.value !== 'closed'
    ? null
    : library.refusal.value,
)

// What a category can be asked to do. The catalog ships the words and the
// operator owns what is inside; the title belongs only to a category they
// created, and the operator may remove either kind (ADR 0029).
const categoryActions = (entry: CategoryRow): MenuItem[] => {
  const category = entry.category
  if (category === null) return []
  const items: MenuItem[] = []
  if (category.custom)
    items.push({
      disabled: library.busy.value,
      icon: 'edit',
      key: 'rename',
      label: t('lists.category.rename'),
    })
  items.push({
    disabled: library.busy.value,
    icon: 'trash',
    key: 'remove',
    label: t('lists.category.remove'),
    separatorBefore: items.length > 0,
  })
  return items
}

// A write that failed says whether the service answered, because what to do
// next differs: start it, or repeat the request.
const refusalFailure = (result: { refusal?: LibraryRefusal }): FailureKind =>
  result.refusal?.kind === 'failed' ? result.refusal.failure : 'unreachable'

const saveFailed = (kind: FailureKind): string =>
  [t('listCard.save.failed'), t(`failure.${kind}.body`)].join(' ')

const capacityLabel = useLibraryCapacityLabel()
const failureBody = (refusal: LibraryRefusal): string => {
  if (refusal.kind === 'capacity') return capacityLabel(refusal.limit)
  return refusal.kind === 'failed' ? t(`failure.${refusal.failure}.body`) : ''
}

const profileActions = (list: ListDetail): MenuItem[] => {
  const items: MenuItem[] = []
  if (list.custom === true)
    items.push({
      disabled: library.busy.value,
      icon: 'edit',
      key: 'rename',
      label: t('lists.list.rename'),
    })
  const memberships = listCategories(list)
  if (activeRow.value?.category)
    items.push({
      disabled: library.stale.value || library.busy.value,
      icon: 'unlink',
      key: 'detach',
      label: t('lists.list.detach'),
    })
  else if (memberships.length > 0)
    items.push({
      icon: 'unlink',
      key: 'detach-category',
      label: t('lists.list.detach'),
      children: memberships.map((entry) => ({
        key: `detach:${entry.id}`,
        icon: 'unlink',
        label: entry.label,
        disabled: library.stale.value || library.busy.value,
      })),
    })
  items.push({
    disabled: library.busy.value,
    icon: 'trash',
    key: 'remove',
    label: t('lists.list.remove'),
    separatorBefore: items.length > 0,
  })
  return items
}

// Every list this category does not already hold, named the way the rows name
// it. The combobox is the search, so the whole catalog can be offered.
const pickableLists = computed<ChoiceOption[]>(() => {
  const category = activeRow.value?.category ?? null
  if (category === null) return []
  const held = new Set(category.lists)
  return library.lists.value
    .filter((list) => !held.has(list.id))
    .map((list) => ({ label: list.title, value: list.id }))
})

const priorityDirty = computed(
  () =>
    priorityDraft.value.join('\0') !== library.defaultPriority.value.join('\0'),
)

usePageGuard(
  () => library.mutating.value,
  () => (priorityDirty.value ? t('lists.priority.unsaved') : ''),
)

const dispositions = computed<SegmentOption[]>(() => [
  { label: t('lists.category.remove.detach'), value: 'detach' },
  { label: t('lists.category.remove.delete'), value: 'delete' },
])

const categoryTitleError = computed(() =>
  categoryTitleTouched.value && categoryTitle.value.trim() === ''
    ? t('lists.category.invalid')
    : '',
)

onMounted(() => {
  const opened = parseLibraryPageHash(route.hash)
  activeCategoryIDs.value = opened.category
  activeListID.value = opened.list
  void library.initialize()
})

watch(
  () => library.stale.value,
  (isStale, wasStale) => {
    if (wasStale && !isStale) settlePendingCategory()
  },
)

const select = (categoryID: string): void => {
  activeCategoryIDs.value = categoryID ? [categoryID] : []
  library.clearRefusal()
  writeLocation()
}

const showCategory = (categoryID: string): void => {
  select(categoryID)
  categoriesOpen.value = false
}

const openList = (listID: string): void => {
  inspectWorkspace(true, () => {
    activeListID.value = listID
    writeLocation()
  })
}

const openRow = (event: MouseEvent, listID: string): void => {
  if (tableDisabled.value || event.defaultPrevented) return
  const target = event.target
  if (target instanceof Element && target.closest('button, a, input, select'))
    return
  openList(listID)
}

const startCreateList = (): void => {
  if (library.stale.value) return
  listSheetError.value = ''
  pendingCreatedListID.value = ''
  listSheetOpen.value = true
}

const closeList = (): void => {
  inspectWorkspace(false, () => {
    activeListID.value = ''
    writeLocation()
  })
}

// The address states where the operator is, so a refresh, a bookmark and the
// composing card's link all land on the same category and the same open list.
const writeLocation = (): void => {
  if (!mounted.value) return
  void router.replace(
    `/lists${libraryPageHash({
      category: activeCategoryIDs.value,
      list: activeListID.value,
    })}`,
  )
}

// A bookmark can outlive a category or list. Only an authoritative read
// may clear the missing part, never a loading placeholder or a stale copy.
watch(
  [rows, library.state, library.stale, removingCategory, removingList],
  () => {
    if (
      library.state.value !== 'ready' ||
      library.stale.value ||
      confirming.value
    )
      return
    const valid = activeCategoryIDs.value.filter((id) =>
      rows.value.some((row) => row.id === id),
    )
    const missing = activeListID.value !== '' && !activeList.value
    if (!missing && valid.length === activeCategoryIDs.value.length) return
    activeCategoryIDs.value = valid
    if (missing) activeListID.value = ''
    writeLocation()
  },
)

const startCreateCategory = (): void => {
  categoriesOpen.value = false
  if (library.stale.value) return
  library.clearRefusal()
  categorySubject.value = null
  categoryTitle.value = ''
  categoryTitleTouched.value = false
  categoryForm.value = 'create'
}

const closeCategoryForm = (): void => {
  if (library.busy.value) return
  categoryForm.value = 'closed'
  categorySubject.value = null
  library.clearRefusal()
}

// A refusal belongs to the confirmation it was stated in. Left behind, it would
// be restated on the page under the title of a different act.
const closeCategoryRemoval = (): void => {
  if (library.busy.value) return
  removingCategory.value = false
  categorySubject.value = null
  library.clearRefusal()
}

const closeListRemoval = (): void => {
  if (library.busy.value) return
  removingList.value = null
  library.clearRefusal()
}

const committed = (status: string): boolean =>
  status === 'saved' || status === 'stale'

const settlePendingCategory = (): void => {
  const created = pendingCategoryID.value
  if (created === '' || library.stale.value) return
  pendingCategoryID.value = ''
  if (rows.value.some((entry) => entry.id === created)) {
    select(created)
    return
  }
  // A successful read is authoritative. If the server omitted the created
  // row, stay on an existing safe context instead of writing a bogus URL.
  if (!rows.value.some((entry) => entry.id === activeCategoryID.value))
    select(rows.value[0]?.id ?? UNCATEGORIZED_ID)
}

const retryLibraryRead = async (): Promise<void> => {
  if (await library.refresh()) settlePendingCategory()
}

const onCategoryAction = (entry: CategoryRow, key: string): void => {
  categoriesOpen.value = false
  const category = entry.category
  if (category === null || library.busy.value) return
  if (key === 'rename') {
    library.clearRefusal()
    categorySubject.value = category
    categoryTitle.value = category.title
    categoryTitleTouched.value = false
    categoryForm.value = 'rename'
    return
  }
  if (key === 'remove') {
    categorySubject.value = category
    categoryLists.value = 'detach'
    library.clearRefusal()
    removingCategory.value = true
  }
}

const onProfileAction = (list: ListDetail, key: string): void => {
  if (library.busy.value) return
  const category = activeRow.value?.category ?? null
  if (key === 'rename' && list.custom === true) {
    openList(list.id)
    return
  }
  if (key.startsWith('detach:') && !library.stale.value) {
    const from = library.categories.value.find(
      (entry) => entry.id === key.slice(7),
    )
    if (from) void detach(from, list)
    return
  }
  if (key === 'detach' && category !== null && !library.stale.value) {
    void detach(category, list)
    return
  }
  if (key === 'remove') startRemoveList(list)
}

// A refusal names the profiles holding the object: deleting again cannot work
// until they change, so the dialog stops offering it. Any other refusal is a
// failure worth retrying, said in one notice.
const inUseRefusal = computed(() => library.refusal.value?.kind === 'inUse')
const listRefusedInUse = computed(
  () => removingList.value !== null && inUseRefusal.value,
)
const categoryRefusedInUse = computed(
  () => removingCategory.value && inUseRefusal.value,
)
const otherRefusal = computed(() => {
  const refusal = library.refusal.value
  return refusal === null || refusal.kind === 'inUse' ? null : refusal
})
const listFailure = computed(() =>
  removingList.value !== null && otherRefusal.value !== null
    ? t('lists.list.remove.failed')
    : null,
)
const categoryFailure = computed(() =>
  removingCategory.value && otherRefusal.value !== null
    ? t('lists.category.failed')
    : null,
)
const refusalBody = computed(() =>
  otherRefusal.value === null ? '' : failureBody(otherRefusal.value),
)

const categoryName = (category: CategoryDetail): string =>
  tor(`category.${category.id}`, category.title)

/**
 * Taking a list out of a category changes what every profile naming that
 * category carries, so the act says what it did and offers the way back.
 */
const detach = async (
  category: CategoryDetail,
  list: ListDetail,
): Promise<void> => {
  const result = await library.detachList(category, list.id)
  if (!committed(result.status) || !mounted.value) return
  const restore = async (): Promise<void> => {
    // The endpoint replaces the whole membership. Even a second detach
    // during the lifetime of this toast invalidates the original snapshot.
    if (!mounted.value || !(await library.refresh()) || !mounted.value) return
    const current = library.categories.value.find(
      (row) => row.id === category.id,
    )
    if (
      !current ||
      !listsByID.value.has(list.id) ||
      current.lists.includes(list.id)
    )
      return
    await library.addList(current, list.id)
  }
  const id = notify({
    action: {
      label: t('action.undo'),
      get disabled() {
        return library.busy.value
      },
      run: () => {
        void restore()
      },
    },
    title: t('lists.detached', {
      category: categoryName(category),
      list: list.title,
    }),
  })
  undoNotices = [
    ...undoNotices.filter((previous) =>
      notices.value.some((entry) => entry.id === previous),
    ),
    id,
  ]
}

// A global toast must not issue a write through a page that has gone away.
let undoNotices: number[] = []
onBeforeUnmount(() => undoNotices.forEach(dismiss))

const startRemoveList = (list: ListDetail): void => {
  if (library.busy.value) return
  library.clearRefusal()
  removingList.value = list
}

const submitCategoryTitle = async (): Promise<void> => {
  categoryTitleTouched.value = true
  const title = categoryTitle.value.trim()
  if (title === '') return
  const category = categorySubject.value
  if (categoryForm.value === 'rename') {
    if (category === null) return
    const result = await library.renameCategory(category.id, title)
    if (committed(result.status)) {
      categoryForm.value = 'closed'
      categorySubject.value = null
      notify({ title: t('lists.category.renamed', { category: title }) })
    }
    return
  }
  if (library.stale.value) return
  const result = await library.addCategory(title)
  if (!committed(result.status) || result.value === undefined) return
  categoryForm.value = 'closed'
  if (result.status === 'saved') {
    // A category made to be filled has to be the one on screen.
    select(result.value.id)
  } else {
    // The write is committed, but this old copy cannot contain the new row.
    // Retry GET completes the selection without repeating the POST.
    pendingCategoryID.value = result.value.id
  }
}

const submitPickedLists = async (listID: string): Promise<void> => {
  const category = activeRow.value?.category ?? null
  if (category === null || listID === '') return
  const result = await library.addList(category, listID)
  if (committed(result.status)) {
    pendingCreatedListID.value = ''
    listSheetOpen.value = false
    listSheetError.value = ''
    return
  }
  if (result.status !== 'failed') return
  const created = pendingCreatedListID.value === listID
  if (result.refusal?.kind === 'capacity') {
    const outcome = t(
      created ? 'lists.list.attach.created' : 'lists.list.attach.existing',
    )
    listSheetError.value = [outcome, failureBody(result.refusal)].join(' ')
    return
  }
  listSheetError.value = created
    ? t('lists.list.attach.failed')
    : [
        t('lists.list.attach.existing'),
        result.refusal && failureBody(result.refusal),
      ].join(' ')
}

const confirmRemoveCategory = async (): Promise<void> => {
  const category = categorySubject.value
  if (category === null) return
  const result = await library.deleteCategory(category.id, categoryLists.value)
  if (committed(result.status)) {
    removingCategory.value = false
    categorySubject.value = null
    notify({
      title: t('lists.category.removed', { category: categoryName(category) }),
    })
    // Only the category that was on screen needs a safe replacement. Removing
    // another row from its overflow menu must not move the operator.
    if (activeCategoryID.value === category.id) select(UNCATEGORIZED_ID)
    else if (activeCategoryIDs.value.includes(category.id)) {
      activeCategoryIDs.value = activeCategoryIDs.value.filter(
        (id) => id !== category.id,
      )
      writeLocation()
    }
  }
}

const confirmRemoveList = async (): Promise<void> => {
  const list = removingList.value
  if (list === null) return
  const result = await library.deleteList(list.id)
  if (committed(result.status)) {
    removingList.value = null
    if (activeListID.value === list.id) closeList()
    notify({ title: t('lists.list.removed', { list: list.title }) })
  }
}

/**
 * A list created while a category is open joins that category, in one edit
 * after the one that created it. The computed row holds nothing, so a list made
 * there is simply a list no category claims.
 */
const createList = async (draft: {
  urls?: string[]
  domains: string[]
  title: string
}): Promise<void> => {
  listSheetError.value = ''
  const created = await library.addCustomList(
    draft.title,
    draft.domains,
    draft.urls,
  )
  if (created.status !== 'saved' || created.value === undefined) {
    if (created.status === 'failed')
      listSheetError.value =
        created.refusal?.kind === 'capacity'
          ? failureBody(created.refusal)
          : saveFailed(refusalFailure(created))
    return
  }
  const category = activeRow.value?.category ?? null
  const createdID = created.value.id
  if (category === null) {
    pendingCreatedListID.value = ''
    listSheetOpen.value = false
  } else {
    pendingCreatedListID.value = createdID
    await submitPickedLists(createdID)
    if (listSheetOpen.value) return
  }
  // A new list lands at the end of a table that can run to fifty rows, out of
  // sight. Its card is what the operator made it for, so it opens on it.
  notify({ title: t('lists.list.created', { list: draft.title }) })
  openList(createdID)
}

const retryCreatedListAttachment = async (): Promise<void> => {
  if (pendingCreatedListID.value === '') return
  const createdID = pendingCreatedListID.value
  await submitPickedLists(createdID)
  if (listSheetOpen.value) return
  const list = listsByID.value.get(createdID)
  if (!list) return
  notify({ title: t('lists.list.created', { list: list.title }) })
  openList(createdID)
}

const onListUpdated = (detail: ListDetail): void => {
  library.acceptUpdatedList(detail)
}

// The column says when each list's sources were last read; a read made in the
// card lands here without reading the library again.
const freshnessText = useFreshnessText()
const now = useNow({ interval: 60_000 })
const listFreshness = (list: ListDetail) =>
  freshnessText.cell(list.freshness, now.value.valueOf())
const listFreshnessLine = (list: ListDetail): string | undefined =>
  list.freshness === undefined || list.freshness.state === 'none'
    ? undefined
    : freshnessText.line(list.freshness, now.value.valueOf()).label

const closeListSheet = (): void => {
  if (library.busy.value) return
  library.clearRefusal()
  listSheetOpen.value = false
  listSheetError.value = ''
  pendingCreatedListID.value = ''
}

const resetPriority = (): void => {
  priorityDraft.value = [...library.defaultPriority.value]
  priorityError.value = ''
}

const filter = computed({
  get: () => activeCategoryIDs.value,
  set: (value: string[]) => {
    activeCategoryIDs.value = value
    library.clearRefusal()
    writeLocation()
  },
})
const tableDisabled = computed(() => library.busy.value || library.stale.value)
watch(
  () => library.defaultPriority.value,
  (ids, previous) => {
    if (
      priorityDraft.value.length === 0 ||
      priorityDraft.value.join('\0') === previous?.join('\0')
    )
      priorityDraft.value = [...ids]
    else
      priorityDraft.value = [
        ...priorityDraft.value.filter((id) => ids.includes(id)),
        ...ids.filter((id) => !priorityDraft.value.includes(id)),
      ]
  },
  { immediate: true },
)
const listCategories = (list: ListDetail): CategoryRow[] =>
  rows.value.filter(
    (row) =>
      row.category !== null &&
      row.members.some((member) => member.id === list.id),
  )
const visibleLists = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  return priorityDraft.value
    .map((id) => listsByID.value.get(id))
    .filter((list): list is ListDetail => list !== undefined)
    .filter(
      (list) =>
        matchesCategories(
          list.id,
          activeCategoryIDs.value,
          library.categories.value,
        ) &&
        [
          list.title,
          list.id,
          ...listCategories(list).map((category) => category.label),
        ].some((label) => label.toLocaleLowerCase().includes(needle)),
    )
})

// What a table with no row says depends on what hides the rows: a typed query
// is quoted back, one category names itself, several categories are stated as
// such, and with no filter at all the library itself is empty.
const emptyMessage = computed(() => {
  const typed = query.value.trim()
  if (typed !== '') return t('create.noMatches', { query: typed })
  if (activeCategoryIDs.value.length === 1) return t('lists.category.empty')
  if (activeCategoryIDs.value.length > 1) return t('listPicker.empty.category')
  return t('lists.empty.library')
})
const tableBody = useTemplateRef<HTMLElement>('tableBody')
const visibleOrder = computed({
  get: () => visibleLists.value.map((list) => list.id),
  set: (ids: string[]) => {
    if (tableDisabled.value) return
    const visible = new Set(ids)
    let index = 0
    priorityDraft.value = priorityDraft.value.map((id) =>
      visible.has(id) ? ids[index++]! : id,
    )
    priorityError.value = ''
  },
})
const sortable = useSortable(tableBody, visibleOrder, {
  handle: '.lists__handle:not(:disabled)',
  filter: '.lists__handle:disabled',
  preventOnFilter: false,
  ...useTableDragGeometry(),
  animation: 200,
  forceFallback: true,
  fallbackOnBody: true,
  fallbackTolerance: 3,
  watchElement: true,
  disabled: tableDisabled.value,
})
watch(tableDisabled, (disabled) => sortable.option('disabled', disabled), {
  flush: 'sync',
})
const movePriority = (id: string, offset: number): void => {
  if (tableDisabled.value) return
  const ids = [...visibleOrder.value]
  const from = ids.indexOf(id)
  const to = from + offset
  if (from < 0 || to < 0 || to >= ids.length) return
  ids.splice(from, 1)
  ids.splice(to, 0, id)
  visibleOrder.value = ids
}

const submitPriority = async (): Promise<void> => {
  if (!priorityDirty.value) return
  const result = await library.setDefaultPriority(priorityDraft.value)
  if (result.status === 'saved') {
    priorityError.value = ''
    return
  }
  if (result.status === 'failed')
    priorityError.value = t(`failure.${refusalFailure(result)}.body`)
}
</script>

<template>
  <section aria-labelledby="lists-title" class="lists">
    <RvPageHeader title-id="lists-title" :title="t('lists.title')">
      <!-- Renaming a category or retiring one is rare and belongs to no single
           row, so it is named here rather than hidden behind the plus beside
           the filters — that plus is where a new category is made, which is
           what a plus means everywhere else on this screen. -->
      <RvButton
        :disabled="library.state.value !== 'ready' || library.busy.value"
        size="touch"
        @click="categoriesOpen = true"
        ><RvIcon name="edit" />{{ t('lists.manageCategories') }}</RvButton
      >
      <RvButton
        :disabled="
          library.state.value !== 'ready' ||
          library.busy.value ||
          library.stale.value
        "
        size="touch"
        variant="primary"
        @click="startCreateList"
        ><RvIcon name="plus" />{{ t('lists.addList') }}</RvButton
      >
    </RvPageHeader>

    <RvStateNotice
      v-if="library.state.value === 'loading'"
      live
      :title="t('lists.loading')"
      tone="busy"
    />
    <RvStateNotice
      v-else-if="library.state.value === 'failed'"
      :body="t(`failure.${library.failure.value}.body`)"
      live
      :title="t('lists.failed')"
      tone="failed"
    >
      <template #action>
        <RvButton @click="library.initialize">{{ t('action.retry') }}</RvButton>
      </template>
    </RvStateNotice>

    <template v-else>
      <RvStateNotice
        v-if="library.stale.value"
        :body="t('lists.stale.body')"
        live
        :title="t('lists.stale')"
        tone="warning"
      >
        <template #action>
          <RvButton :disabled="library.busy.value" @click="retryLibraryRead">
            <RvIcon name="refresh" :spin="library.refreshing.value" />
            {{
              library.refreshing.value
                ? t('lists.refresh.busy')
                : t('lists.refresh')
            }}
          </RvButton>
        </template>
      </RvStateNotice>
      <CategoryFilters
        v-model="filter"
        v-model:query="query"
        :categories="library.categories.value"
        :lists="library.lists.value"
        :disabled="library.busy.value"
        :action-disabled="library.stale.value"
        :action-label="t('lists.addCategory')"
        @action="startCreateCategory"
      />
      <div v-if="priorityDirty" class="lists__order-bar">
        <RvStatus
          class="lists__order-dirty"
          :label="t('profile.edit.dirty')"
          tone="warning"
        />
        <RvButton
          :disabled="tableDisabled"
          size="compact"
          variant="quiet"
          @click="resetPriority"
          >{{ t('lists.priority.cancel') }}</RvButton
        >
        <RvButton
          :disabled="tableDisabled"
          size="compact"
          variant="primary"
          :loading="library.busy.value"
          @click="submitPriority"
          >{{ t('lists.priority.save') }}</RvButton
        >
      </div>
      <InUseRefusal
        v-if="paneRefusal?.kind === 'inUse'"
        :profiles="paneRefusal.profiles"
        subject="category"
      />
      <RvStateNotice
        v-else-if="paneRefusal !== null || priorityError !== ''"
        :title="
          t(priorityError ? 'lists.priority.failed' : 'lists.category.failed')
        "
        :body="priorityError || (paneRefusal ? failureBody(paneRefusal) : '')"
        live
        tone="failed"
      />
      <!-- The pane the table scrolls inside. It has no role and no name of its
           own, and a test reads the geometry and the scroll extent it owns, so
           it carries a test hook. -->
      <RvTable
        class="lists__workspace"
        data-testid="rv-lists-workspace"
        dense
        sticky-header
      >
        <thead>
          <tr>
            <th class="lists__priority-column" scope="col">
              <span class="rv-visually-hidden">{{
                t('lists.priority.column')
              }}</span>
            </th>
            <th scope="col">{{ t('listPicker.column.list') }}</th>
            <th class="lists__category-column" scope="col">
              {{ t('listPicker.column.category') }}
            </th>
            <th class="lists__updated-column" scope="col">
              {{ t('lists.column.updated') }}
            </th>
            <th class="lists__action-column" scope="col">
              <span class="rv-visually-hidden">{{
                t('lists.column.actions')
              }}</span>
            </th>
          </tr>
        </thead>
        <tbody ref="tableBody" class="lists__members">
          <tr
            v-for="list in visibleLists"
            :key="list.id"
            class="lists__list-row"
            :data-id="list.id"
            @click="openRow($event, list.id)"
          >
            <td class="lists__priority-column">
              <RvPriorityHandle
                class="lists__handle"
                :label="
                  t('profile.priority.move.aria', {
                    list: list.title,
                    position: priorityDraft.indexOf(list.id) + 1,
                    total: priorityDraft.length,
                  })
                "
                :disabled="tableDisabled"
                :index="visibleOrder.indexOf(list.id)"
                :count="visibleOrder.length"
                @move="movePriority(list.id, $event)"
              >
                <span aria-hidden="true" class="lists__position">{{
                  priorityDraft.indexOf(list.id) + 1
                }}</span>
              </RvPriorityHandle>
            </td>
            <th scope="row">
              <button
                type="button"
                class="lists__list-name"
                :disabled="library.busy.value"
                @click="openList(list.id)"
              >
                <span>{{ list.title }}</span>
              </button>
            </th>
            <td class="lists__category-column">
              <CategoryLabel
                v-for="category in listCategories(list)"
                :id="category.id"
                :key="category.id"
                :label="category.label"
              /><span v-if="listCategories(list).length === 0">{{
                t('listPicker.other')
              }}</span>
            </td>
            <td
              class="lists__updated-column"
              :class="`lists__updated--${listFreshness(list).tone}`"
              :title="listFreshnessLine(list)"
            >
              {{ listFreshness(list).label }}
            </td>
            <td class="lists__action-column">
              <RvMenu
                :disabled="library.busy.value"
                :items="profileActions(list)"
                :label="t('lists.list.menu', { list: list.title })"
                @select="onProfileAction(list, $event)"
              />
              <button
                type="button"
                class="lists__open"
                :disabled="tableDisabled"
                :aria-label="t('listDetail.open.aria', { list: list.title })"
                @click="openList(list.id)"
              >
                <RvIcon name="chevron" class="lists__open-indicator" />
              </button>
            </td>
          </tr>
        </tbody>

        <template #after
          ><p v-if="visibleLists.length === 0" class="lists__empty">
            {{ emptyMessage }}
          </p></template
        >
      </RvTable>
    </template>

    <RvDialog
      :open="categoriesOpen"
      :title="t('lists.manageCategories')"
      :close-label="t('action.close')"
      :dismissible="!library.busy.value"
      variant="panel"
      @update:open="categoriesOpen = $event"
    >
      <section
        :aria-label="t('listPicker.collections')"
        class="lists__collections"
      >
        <ul class="lists__groups">
          <li
            v-for="entry in rows"
            :key="entry.id"
            class="lists__group"
            :class="{ 'lists__group--active': activeRow?.id === entry.id }"
          >
            <div class="lists__category-row">
              <button
                :aria-current="activeRow?.id === entry.id ? 'true' : undefined"
                class="lists__category"
                :disabled="library.busy.value"
                type="button"
                @click="showCategory(entry.id)"
              >
                <span class="lists__category-copy">
                  <strong>{{ entry.label }}</strong>
                  <small>{{
                    tc('create.category.size', entry.members.length)
                  }}</small>
                </span>
              </button>
              <RvMenu
                v-if="categoryActions(entry).length > 0"
                :disabled="library.busy.value"
                :items="categoryActions(entry)"
                :label="t('lists.category.menu', { category: entry.label })"
                @select="onCategoryAction(entry, $event)"
              />
            </div>
          </li>
        </ul>
      </section>
    </RvDialog>

    <RvDialog
      :close-label="t('action.close')"
      :dismissible="!library.busy.value"
      :open="categoryForm !== 'closed'"
      :title="
        categoryForm === 'rename'
          ? t('lists.category.rename.title')
          : t('lists.category.new')
      "
      variant="panel"
      @update:open="$event === false && closeCategoryForm()"
    >
      <form class="lists__form" @submit.prevent="submitCategoryTitle">
        <RvField
          class="lists__field"
          :error="categoryTitleError"
          input-id="lists-category-title"
          :label="t('lists.category.field')"
        >
          <template #default="{ describedBy, invalid }">
            <RvTextInput
              v-model="categoryTitle"
              :described-by="describedBy"
              :disabled="
                library.busy.value ||
                (library.stale.value && categoryForm === 'create')
              "
              input-id="lists-category-title"
              :invalid="invalid"
            />
          </template>
        </RvField>
        <template v-if="library.refusal.value !== null">
          <InUseRefusal
            v-if="library.refusal.value.kind === 'inUse'"
            :profiles="library.refusal.value.profiles"
            subject="category"
          />
          <RvStateNotice
            v-else
            :body="failureBody(library.refusal.value)"
            live
            :title="t('lists.category.failed')"
            tone="failed"
          />
        </template>
      </form>
      <template #footer>
        <RvButton
          :disabled="library.busy.value"
          variant="quiet"
          @click="closeCategoryForm"
        >
          {{ t('action.cancel') }}
        </RvButton>
        <RvButton
          :disabled="
            library.busy.value ||
            (library.stale.value && categoryForm === 'create')
          "
          :loading="library.busy.value"
          variant="primary"
          @click="submitCategoryTitle"
        >
          {{
            categoryForm === 'rename'
              ? t('lists.category.save')
              : t('lists.category.create')
          }}
        </RvButton>
      </template>
    </RvDialog>

    <ListSheet
      :busy="library.busy.value"
      :category-title="activeRow?.category?.title ?? null"
      :created-pending-attachment="pendingCreatedListID !== ''"
      :error="listSheetError"
      :existing="pickableLists"
      :open="listSheetOpen"
      @add="submitPickedLists"
      @close="closeListSheet"
      @create="createList"
      @retry-attachment="retryCreatedListAttachment"
    />

    <!-- Deleting a category asks the one question it has to ask: what becomes
         of the lists it holds. -->
    <RvConfirmDialog
      :busy="library.busy.value"
      :cancel-label="t(categoryRefusedInUse ? 'action.close' : 'action.cancel')"
      :close-label="t('action.close')"
      :confirm-label="t('lists.category.remove.submit')"
      :confirmable="!categoryRefusedInUse"
      :error="categoryFailure"
      :open="removingCategory"
      :title="
        t('lists.category.remove.title', {
          category:
            categorySubject === null ? '' : categoryName(categorySubject),
        })
      "
      @confirm="confirmRemoveCategory"
      @update:open="$event === false && closeCategoryRemoval()"
    >
      <template #choices>
        <RvSegmented
          v-model="chosenDisposition"
          :disabled="library.busy.value"
          :label="t('lists.category.remove.question')"
          name="lists-category-disposition"
          :options="dispositions"
        />
      </template>
      <template #refusal>
        <InUseRefusal
          v-if="library.refusal.value?.kind === 'inUse'"
          :profiles="library.refusal.value.profiles"
          subject="category"
        />
      </template>
      <template #error>{{ refusalBody }}</template>
    </RvConfirmDialog>

    <RvConfirmDialog
      :busy="library.busy.value"
      :cancel-label="t(listRefusedInUse ? 'action.close' : 'action.cancel')"
      :close-label="t('action.close')"
      :confirm-label="t('lists.list.remove.submit')"
      :confirmable="!listRefusedInUse"
      :error="listFailure"
      :irreversible="t('confirm.irreversible')"
      :open="removingList !== null"
      :title="t('lists.list.remove.title', { list: removingList?.title ?? '' })"
      @confirm="confirmRemoveList"
      @update:open="$event === false && closeListRemoval()"
    >
      {{ t('lists.list.remove.body') }}
      <template #refusal>
        <InUseRefusal
          v-if="library.refusal.value?.kind === 'inUse'"
          :profiles="library.refusal.value.profiles"
          subject="list"
        />
      </template>
      <template #error>{{ refusalBody }}</template>
    </RvConfirmDialog>

    <ListDetailDialog
      :disabled="library.busy.value"
      mode="library"
      :list="activeList"
      @close="closeList"
      @observed="library.acceptFreshness"
      @remove="startRemoveList"
      @updated="onListUpdated"
    />
  </section>
</template>

<style scoped>
.lists {
  container-type: inline-size;
  view-transition-name: library-content;
  display: flex;
  flex-direction: column;
  gap: var(--rv-space-4);
  width: 100%;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.lists__order-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--rv-space-3);
  font-size: var(--rv-text-meta);
  color: var(--rv-color-ink-muted);
}

/* The order is said once, at the start of the bar, and the acts on it stand at
   the end. */
.lists__order-dirty {
  margin-inline-end: auto;
}

/* The table's standing height comes from the window rather than from what the
   header and the filters leave over: a definite height is what keeps the rows
   scrolling inside this frame, so a notice or the order bar lengthens the page
   instead of shortening the table. */
.lists__workspace {
  position: relative;
  flex: none;
  height: var(--rv-library-height);
  min-width: 0;
  min-height: 0;
  overflow: auto;

  --rv-table-min-width: var(--rv-measure-field);
  --rv-table-layout: fixed;
}

.lists__workspace thead th {
  color: var(--rv-color-ink-muted);
  font-weight: 600;
}

.lists__workspace .lists__priority-column {
  width: calc(var(--rv-table-action-width) + var(--rv-space-4));
}

.lists__workspace .lists__action-column {
  width: auto;
  min-width: calc(var(--rv-table-action-width) * 2);
  padding-inline: var(--rv-space-1);
  text-align: end;
  white-space: nowrap;
}

.lists__workspace th:nth-child(2) {
  width: var(--rv-catalog-name-column);
}

.lists__category-column {
  width: var(--rv-catalog-category-column);
}

.lists__updated-column {
  width: var(--rv-catalog-updated-column);
  color: var(--rv-color-ink-muted);
  font-size: var(--rv-text-dense);
  white-space: nowrap;
}

.lists__updated--failed {
  color: var(--rv-color-status-failed);
}

.lists__list-row {
  cursor: pointer;
}

.lists__list-row:hover {
  background: var(--rv-color-surface-hover);
}

.lists__open-indicator {
  flex: none;
  transform: rotate(-90deg);
  color: var(--rv-color-ink-muted);
}

.lists__position {
  min-width: 2ch;
  font-size: var(--rv-text-meta);
  text-align: end;
}

.lists__list-name {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--rv-space-2);
  width: 100%;
  min-height: var(--rv-control-default);
  padding: var(--rv-space-2) 0;
  font: inherit;
  color: var(--rv-color-ink);
  text-align: start;
  overflow-wrap: anywhere;
  background: transparent;
  border: 0;
  cursor: pointer;
}

.lists__list-name > span {
  min-width: 0;
}

.lists__list-row.sortable-ghost {
  opacity: var(--rv-drag-ghost-opacity);
}

.lists__collections {
  display: grid;
  min-height: 0;
}

.lists__groups {
  max-height: var(--rv-overlay-height);
  overflow-y: auto;
  border-top: var(--rv-border-hair) solid var(--rv-color-rule);
}

.lists__group {
  border-bottom: var(--rv-border-hair) solid var(--rv-color-rule);
}

.lists__group--active {
  background: var(--rv-color-surface-muted);
}

.lists__category-row {
  display: flex;
  align-items: center;
}

.lists__category {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--rv-space-3);
  justify-content: space-between;
  min-width: 0;
  min-height: var(--rv-row-dense);
  padding: var(--rv-space-2) 0;
  font: inherit;
  color: var(--rv-color-ink);
  text-align: start;
  background: transparent;
  border: 0;
  cursor: pointer;
}

.lists__category-copy {
  display: grid;
  gap: var(--rv-space-1);
}

.lists__category-copy small {
  color: var(--rv-color-ink-muted);
}

.lists__form {
  display: grid;
  gap: var(--rv-space-4);
}

.lists__empty {
  padding: var(--rv-space-5);
  color: var(--rv-color-ink-muted);
}

.lists__field {
  max-width: var(--rv-measure-field);
}

.lists__form-note {
  color: var(--rv-color-ink-muted);
}

@media (width <= 64rem), (height <= 36rem) {
  .lists {
    view-transition-name: library-content;
    height: auto;
  }

  .lists__workspace {
    flex: none;
    height: var(--rv-picker-mobile-height);
  }
}

@container (width <= 40rem) {
  /* A narrow library keeps the names and categories; the moment of the last
     read is on the list's own card. */
  .lists__updated-column {
    display: none;
  }

  .lists__workspace .lists__priority-column {
    width: calc(var(--rv-picker-priority-width) + var(--rv-space-2));
    padding-inline: var(--rv-space-1);
  }

  .lists__workspace .lists__priority-column[scope='col'] {
    font-size: var(--rv-text-meta);
    overflow-wrap: anywhere;
  }
}

/* The fallback is portalled outside its table; retain table column geometry. */
.lists__list-row.sortable-fallback {
  display: table;
  table-layout: fixed;
  border-collapse: collapse;
  background: var(--rv-color-surface-muted);
}

.lists__open {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--rv-control-compact);
  height: var(--rv-control-compact);
  padding: 0;
  color: var(--rv-color-ink-muted);
  background: transparent;
  border: 0;
  border-radius: var(--rv-radius-sm);
  cursor: pointer;
}

.lists__open:hover {
  background: var(--rv-color-surface-hover);
}
</style>
