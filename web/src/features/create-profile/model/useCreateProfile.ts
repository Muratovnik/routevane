import { computed, ref, watch } from 'vue'

import {
  applyDefaultPriority,
  cloneComposition,
  compositionSignature,
  listIdentityLabels,
  normalizeComposition,
  resolvedComposition,
  listIncluded,
  toggleCompositionList,
} from '@/entities/profile-composition/model/composition'
import { useCompositionForecast } from '@/entities/profile-composition/model/forecast'
import {
  loadCatalog,
  loadCatalogCached,
  localizedTargetTitle,
  type Catalog,
  type CategoryDetail,
  type ListDetail,
  type TargetOption,
} from '@/shared/api/catalog'
import { loadDeployableTargets } from '@/shared/api/deploy'
import {
  failureKind,
  readError,
  RoutevaneAPIError,
  type FailureKind,
} from '@/shared/api/http'
import {
  createProfile,
  profileListLimit,
  refusedProfileListLimit,
  type ProfileComposition,
  type ProfileListLimit,
  type TargetForecast,
} from '@/shared/api/profiles'
import { useLocale } from '@/shared/i18n/useLocale'
import { useFreshCatalog } from '@/shared/model/useFreshCatalog'
import { useSurfacePreferences } from '@/shared/model/useSurfacePreferences'

export type CatalogState = 'loading' | 'ready' | 'empty' | 'failed'
export type FlowState =
  'idle' | 'creating' | 'created' | 'failed' | 'unconfirmed'
export type CreatedProfileSetup = { profileID: string; targetID: string }

const PROFILE_NAME_LIMIT = 120

/**
 * Building one profile: pick what goes in it and the first consumer it should
 * serve. The target still belongs to an output, not to the profile; carrying its
 * id to the profile page lets that page create and publish the output while it can
 * retain the one-time subscription URL.
 *
 * Two kinds of pick, and the difference is the point. A category is a
 * reference: the profile follows it, so a list the category gains later arrives
 * without an edit. A list is named outright and stays whatever the operator
 * chose. Neither is a copy, so a list carried by two categories is still one
 * list in the result.
 *
 * The search field is a view over the catalog, never a selection: a list
 * picked and then filtered out of view stays picked, and the counter says so.
 * The name is proposed from what was picked and stays editable, so creating a
 * profile never waits on the operator inventing a title.
 */
export const useCreateProfile = (initialList = '') => {
  const initialListMissing = ref(false)
  let requestedList = initialList
  const preferences = useSurfacePreferences()
  const { locale, tor } = useLocale()
  const forecast = useCompositionForecast()
  const catalog = ref<Catalog | null>(null)
  const catalogState = ref<CatalogState>('loading')
  // Why the catalog did not load: nothing answered, or the service refused.
  const catalogFailure = ref<FailureKind>('unreachable')
  const flowState = ref<FlowState>('idle')
  const composition = ref<ProfileComposition>({
    lists: [],
    categories: [],
    exclusions: [],
    listDomains: {},
    priority: [],
  })
  const selectedListIDs = computed(() => composition.value.lists)
  const selectedCategoryIDs = computed(() => composition.value.categories)
  const name = ref('')
  const nameEdited = ref(false)
  const selectedTargetID = ref('')
  const deployableIDs = ref<Set<string>>(new Set())
  const defaultPriority = ref<string[]>([])
  const priorityCustomized = ref(false)
  const emptySelection = compositionSignature(composition.value)
  const initialSelection = ref(emptySelection)
  const removedSelections = ref<string[]>([])

  const lists = computed<ListDetail[]>(() => catalog.value?.listDetails ?? [])
  const categories = computed<CategoryDetail[]>(
    () => catalog.value?.categories ?? [],
  )
  const targets = computed<TargetOption[]>(() =>
    (catalog.value?.targets ?? []).filter(
      (target) => !preferences.hiddenTargets.value.includes(target.id),
    ),
  )
  const targetGroups = computed<{ kind: string; targets: TargetOption[] }[]>(
    () =>
      (['router', 'app'] as const)
        .map((kind) => ({
          kind,
          targets: targets.value.filter((target) => target.kind === kind),
        }))
        .filter((group) => group.targets.length > 0),
  )

  /**
   * What the profile will publish: named lists plus every selected category's
   * members, deduplicated. The server resolves this again at build time; the
   * screen computes it so the operator sees the real size before saving.
   */
  const resolvedListIDs = computed<string[]>(() =>
    resolvedComposition(composition.value, categories.value),
  )
  const selectionLimit = computed(() =>
    profileListLimit(resolvedListIDs.value.length),
  )
  const refusedListLimit = ref<ProfileListLimit | null>(null)
  const listLimit = computed(
    () =>
      selectionLimit.value ??
      refusedListLimit.value ??
      forecast.listLimit.value,
  )

  const titleOf = (listID: string): string =>
    lists.value.find((detail) => detail.id === listID)?.title ?? listID

  // The proposal speaks the interface's language: a collection is named by the
  // dictionary where it has a word for it, by the catalog otherwise — the same
  // rule the picker renders it with.
  const proposedName = computed(() => {
    const parts = [
      ...selectedCategoryIDs.value.map((id) =>
        tor(
          `category.${id}`,
          categories.value.find((entry) => entry.id === id)?.title ?? id,
        ),
      ),
      ...selectedListIDs.value.map(titleOf),
    ]
    const full = parts.join(', ')
    if ([...full].length <= PROFILE_NAME_LIMIT) return full
    // The service counts Unicode code points. Preserve the first title and
    // count the remaining selections instead of cutting through a list name.
    const suffix = parts.length > 1 ? ` +${parts.length - 1}` : ''
    const first = [...(parts[0] ?? '')]
    const room = PROFILE_NAME_LIMIT - suffix.length
    return first.length <= room
      ? first.join('') + suffix
      : first
          .slice(0, room - 1)
          .join('')
          .trimEnd() +
          '…' +
          suffix
  })

  watch(proposedName, (proposal) => {
    if (!nameEdited.value) name.value = proposal
  })

  // The list named by the incoming link can be recovered from that link.
  // Only edits made here need confirmation, and a completed POST must let
  // the parent continue to the first format's setup.
  const dirty = computed(
    () =>
      flowState.value !== 'created' &&
      ((nameEdited.value && name.value !== proposedName.value) ||
        selectedTargetID.value !== '' ||
        compositionSignature(composition.value, categories.value) !==
          initialSelection.value),
  )

  // A new profile follows the library until the first manual reorder.
  // From then on the picker keeps even unchecked rows in the draft order.
  watch([resolvedListIDs, defaultPriority], () => {
    if (priorityCustomized.value) return
    const next = applyDefaultPriority(
      composition.value,
      categories.value,
      defaultPriority.value,
    )
    if (
      (next.priority ?? []).join('\0') ===
      (composition.value.priority ?? []).join('\0')
    )
      return
    composition.value = next
  })

  // Every change to the draft asks the server what it would weigh, in every
  // format at once: the operator is choosing between formats here, so a
  // forecast for the selected one alone would leave the alternatives blank.
  watch(
    [composition, resolvedListIDs],
    () => {
      refusedListLimit.value = null
      if (selectionLimit.value) {
        forecast.forget()
        return
      }
      forecast.request(composition.value, resolvedListIDs.value)
    },
    { immediate: true },
  )

  const selectedForecast = computed<TargetForecast | null>(() =>
    selectedTargetID.value === ''
      ? null
      : forecast.forTarget(selectedTargetID.value),
  )

  // Only a delivered answer stops anything. An unknown forecast — not asked
  // for yet, still in flight, or refused — leaves creating available.
  const blocked = computed(
    () =>
      !forecast.pending.value &&
      selectedForecast.value !== null &&
      !selectedForecast.value.incompleteLists?.length &&
      !selectedForecast.value.fits,
  )

  /**
   * A format that would hold this profile, offered when the chosen one would not.
   * A router is proposed before an application when the operator was already
   * choosing a router, because swapping kind is a different decision from
   * swapping format.
   */
  const suggestedTarget = computed<TargetOption | null>(() => {
    if (!blocked.value) return null
    const selectedKind = targets.value.find(
      (target) => target.id === selectedTargetID.value,
    )?.kind
    const fitting = targets.value.filter((target) => {
      const answer = forecast.forTarget(target.id)
      return answer?.fits === true && !answer.incompleteLists?.length
    })
    return (
      fitting.find((target) => target.kind === selectedKind) ??
      fitting[0] ??
      null
    )
  })

  const suggestedTargetTitle = computed(() =>
    localizedTargetTitle(suggestedTarget.value, locale.value),
  )

  // A created profile is handed to the caller, which leaves this screen for it.
  // Until it has, the draft stays held: a second activation would store a
  // second profile.
  const busy = computed(
    () =>
      flowState.value === 'creating' ||
      flowState.value === 'created' ||
      flowState.value === 'unconfirmed',
  )
  watch([targets, busy], ([options, held]) => {
    if (
      !held &&
      !options.some((target) => target.id === selectedTargetID.value)
    )
      selectedTargetID.value = ''
  })
  // What stands in the way of storing the draft, apart from the guards above:
  // the three things a profile cannot be stored without. They are known at all
  // times and shown only once the operator has tried to create, so a form that
  // has not been touched does not open on a column of errors.
  const problems = computed(() => ({
    lists: resolvedListIDs.value.length === 0,
    name: name.value.trim() === '',
    target: !targets.value.some(
      (target) => target.id === selectedTargetID.value,
    ),
  }))
  const attempted = ref(false)
  const shownProblems = computed(() =>
    attempted.value
      ? problems.value
      : { lists: false, name: false, target: false },
  )
  const valid = computed(
    () =>
      !problems.value.lists && !problems.value.name && !problems.value.target,
  )
  // Whether pressing create may act at all. A missing field is not a reason to
  // withdraw the button: pressing it states what is missing.
  const startable = computed(
    () =>
      catalogState.value === 'ready' &&
      targets.value.length > 0 &&
      !busy.value &&
      !listLimit.value &&
      !blocked.value,
  )
  const canCreate = computed(() => startable.value && valid.value)

  // Resolve live membership against the new catalog, but take the names of
  // anything lost from the old copy while they are still available.
  const reconcileSelection = (next: Catalog): void => {
    const available = new Set(next.listDetails.map((list) => list.id))
    const groups = new Set(next.categories.map((category) => category.id))
    const draft = composition.value
    const retained = normalizeComposition(
      {
        ...draft,
        lists: draft.lists.filter((id) => available.has(id)),
        categories: draft.categories.filter((id) => groups.has(id)),
        exclusions: draft.exclusions.filter((id) => available.has(id)),
      },
      next.categories,
    )
    const included = new Set(resolvedComposition(retained, next.categories))
    const removed = resolvedListIDs.value.filter((id) => !included.has(id))
    const dropped = categories.value.filter(
      ({ id }) => draft.categories.includes(id) && !groups.has(id),
    )
    if (removed.length || dropped.length) {
      const labels = listIdentityLabels(lists.value)
      removedSelections.value = [
        ...dropped.map(({ id, title }) => tor(`category.${id}`, title)),
        ...removed.map((id) => labels.get(id) ?? id),
      ]
    }
    if (!available.has(initialList)) initialSelection.value = emptySelection
    composition.value = retained
  }

  const registerCatalog = (next: Catalog): void => {
    if (catalog.value) reconcileSelection(next)
    catalog.value = next
    if (!priorityCustomized.value)
      defaultPriority.value =
        next.defaultPriority ?? next.listDetails.map((list) => list.id)
    catalogState.value = next.listDetails.length === 0 ? 'empty' : 'ready'
    // Apply the handoff once, after a successful read. A retry or a later
    // catalog refresh must not restore a choice the operator has since cleared.
    if (requestedList) {
      initialListMissing.value = !lists.value.some(
        (list) => list.id === requestedList,
      )
      if (!initialListMissing.value)
        composition.value = toggleCompositionList(
          composition.value,
          categories.value,
          requestedList,
        )
      initialSelection.value = compositionSignature(
        composition.value,
        categories.value,
      )
      requestedList = ''
    }
  }

  const initialize = async (): Promise<void> => {
    catalogState.value = 'loading'
    const [loadedCatalog, deployables] = await Promise.allSettled([
      requestedList ? loadCatalog() : loadCatalogCached(),
      loadDeployableTargets(),
    ])
    if (deployables.status === 'fulfilled') {
      deployableIDs.value = new Set(
        deployables.value.map((entry) => entry.targetID),
      )
    }
    if (loadedCatalog.status === 'rejected') {
      catalogFailure.value = failureKind(loadedCatalog.reason)
      catalogState.value = 'failed'
      return
    }
    registerCatalog(loadedCatalog.value)
  }

  const setName = (value: string): void => {
    if (busy.value) return
    nameEdited.value = true
    name.value = value
  }

  const setPriority = (ids: string[]): void => {
    if (busy.value) return
    priorityCustomized.value = true
    composition.value = normalizeComposition(
      { ...cloneComposition(composition.value), priority: ids },
      categories.value,
    )
  }

  const removeList = (id: string): void => {
    if (busy.value || !listIncluded(composition.value, categories.value, id))
      return
    composition.value = toggleCompositionList(
      composition.value,
      categories.value,
      id,
    )
  }

  const catalogRefresh = useFreshCatalog(
    registerCatalog,
    () => busy.value || catalogState.value === 'loading',
  )

  const setTarget = (id: string): void => {
    if (busy.value || !targets.value.some((target) => target.id === id)) return
    selectedTargetID.value = id
  }

  const deployable = (targetID: string): boolean =>
    deployableIDs.value.has(targetID)

  const forecastFor = (targetID: string): TargetForecast | null =>
    forecast.forTarget(targetID)

  const targetTitle = (target: TargetOption): string =>
    localizedTargetTitle(target, locale.value)

  const selectedTargetTitle = computed(() =>
    localizedTargetTitle(
      targets.value.find((target) => target.id === selectedTargetID.value),
      locale.value,
    ),
  )

  /** create stores the profile and carries the chosen first output to its page. */
  const create = async (): Promise<CreatedProfileSetup | null> => {
    if (!startable.value) return null
    if (!valid.value) {
      attempted.value = true
      return null
    }
    try {
      flowState.value = 'creating'
      const profile = await createProfile(name.value.trim(), composition.value)
      flowState.value = 'created'
      return {
        profileID: profile.id,
        targetID: selectedTargetID.value,
      }
    } catch (reason) {
      const limit = refusedProfileListLimit(reason)
      if (limit) {
        refusedListLimit.value = limit
        forecast.forget()
        flowState.value = 'idle'
        void catalogRefresh.retry()
        return null
      }
      // Creation allocates an ID on the server. A lost or unreadable success,
      // including a bodyless desktop 503, can follow a committed write.
      flowState.value =
        reason instanceof RoutevaneAPIError &&
        reason.status >= 400 &&
        reason.status < 600 &&
        readError(reason.payload) !== null
          ? 'failed'
          : 'unconfirmed'
      return null
    }
  }

  // The operator has checked the shelf. This releases the draft for editing
  // without submitting it or inferring identity from a name or composition.
  const resumeDraft = (): void => {
    if (flowState.value === 'unconfirmed') flowState.value = 'idle'
  }

  return {
    catalogFailure,
    catalogRefresh,
    blocked,
    busy,
    canCreate,
    catalogState,
    categories,
    composition,
    create,
    deployable,
    defaultPriority,
    dirty,
    flowState,
    forecastFor,
    initialize,
    initialListMissing,
    listLimit,
    refreshForLimit: forecast.listLimit,
    name,
    observing: forecast.observing,
    forecastPending: forecast.pending,
    forecastFailure: forecast.failure,
    refreshSources: () =>
      forecast.refresh(composition.value, resolvedListIDs.value),
    retryForecast: () =>
      forecast.retry(composition.value, resolvedListIDs.value),
    registerCatalog,
    resumeDraft,
    removedSelections,
    removeList,
    resolvedListIDs,
    selectedCategoryIDs,
    selectedForecast,
    shownProblems,
    selectedListIDs,
    selectedTargetID,
    selectedTargetTitle,
    lists,
    setName,
    setPriority,
    setTarget,
    startable,
    suggestedTarget,
    suggestedTargetTitle,
    targetGroups,
    targets,
    targetTitle,
  }
}
