import { useDebounceFn, useEventListener } from '@vueuse/core'
import { onScopeDispose, ref } from 'vue'

import { listChanges } from '@/shared/lib/listChanges'
import { refreshList } from '@/shared/api/catalog'
import { RoutevaneAPIError } from '@/shared/api/http'
import {
  previewComposition,
  refusedProfileListLimit,
  type PreviewSettings,
  type ProfileComposition,
  type ProfileListLimit,
  type TargetForecast,
} from '@/shared/api/profiles'
import { useLocale } from '@/shared/i18n/useLocale'

// A draft settles between clicks, not during them. Half a second is long enough
// that picking three lists in a row is one question to the server, and short
// enough that the answer arrives while the operator is still looking at what
// they picked.
const SETTLE_DELAY = 500

/**
 * Which lists this tab has already asked the local service to observe on a
 * forecast's behalf.
 *
 * It outlives one screen because the observation it causes belongs to the
 * running service rather than to the screen that asked for it: moving between
 * the composer and a list must not read the same sources again. It is also the
 * loop guard — a list that was observed and still yields no forecast is
 * not automatically observed twice without a source configuration change.
 */
const observedForForecast = new Set<string>()

/**
 * forgetForecastObservations drops that record. Nothing in the product calls
 * it — a reload is what ends a session — and it exists so a test can state the
 * once-per-list guarantee from a known starting point.
 */
export const forgetForecastObservations = (): void => {
  observedForForecast.clear()
}

type Ask = {
  attempt: number
  composition: ProfileComposition
  resolved: string[]
  targets: string[]
  keepAddresses: string[]
  settings: PreviewSettings
}

export const useListLimitLabel = () => {
  const { t, formatNumber } = useLocale()
  return (limit: ProfileListLimit): string =>
    t('profile.priority.limit', {
      count: formatNumber(limit.projected),
      max: formatNumber(limit.maximum),
    })
}

// Keep exact bytes here. Rounding both sides to kB can hide the difference
// between a file that fits and one that exceeds the budget by one byte.
export const useCapacityLabel = () => {
  const { t, formatNumber } = useLocale()
  return (limit: NonNullable<TargetForecast['capacityLimit']>): string =>
    t(`forecast.capacity.${limit.kind}`, {
      count: formatNumber(limit.projected),
      max: formatNumber(limit.maximum),
    })
}

/**
 * What one read of the endpoint settled.
 *
 * 'landed' — an answer is on screen. 'unread' — the service cannot weigh this
 * draft until it has observed it. 'silent' — anything else, including an
 * answer that no longer describes the draft: the screen says nothing.
 */
type Outcome = 'landed' | 'unread' | 'silent'

// A forecast for a composition nothing has ever observed is not a malformed
// request; it is a question the service cannot answer yet.
// A legacy draft 404 asked for a source read. With a saved profile ID it
// instead means the profile is missing, which source reads cannot repair.
const unobserved = (reason: unknown, settings: PreviewSettings): boolean =>
  reason instanceof RoutevaneAPIError &&
  ((reason.status === 404 && !settings.profileID) ||
    (reason.status === 422 && reason.code === 'partial_coverage'))

/**
 * What the draft would weigh, per format, kept beside the draft itself.
 *
 * Unavailable forecasts block nothing and never count as a fit. The service
 * can also explicitly reject a selection whose category grew since the last
 * catalog read. This is a limit on saving, separate from a format's forecast.
 *
 * One refusal is answered rather than accepted. A list whose sources have
 * never been read cannot be weighed, so the surface reads them once — the same
 * thing the list card does when it opens on unread contents — and asks
 * again. Once per list and once per draft: a second refusal is final, so a
 * catalog that genuinely cannot be forecast costs one round trip, not a loop.
 *
 * A superseded answer is dropped rather than landed, so a slow reply for an
 * earlier draft can never describe the draft on screen. The last delivered
 * answer is retained during a recalculation. Consumers check pending before
 * showing its numbers or using it to block the draft.
 */
export const useCompositionForecast = (delay = SETTLE_DELAY) => {
  const forecasts = ref<TargetForecast[]>([])
  const pending = ref(false)
  // True only while sources are being read for a forecast. It explains a wait;
  // it never gates anything.
  const observing = ref(false)
  // Bumped whenever an answer in flight stops describing the draft. The
  // debouncer owns waiting; this owns which answer is still the current one.
  let issued = 0
  let current: Ask | null = null
  const failure = ref<'coverage' | 'unavailable' | null>(null)
  const listLimit = ref<ProfileListLimit | null>(null)
  const requestCurrent = (): void => {
    if (current && !observing.value)
      request(
        current.composition,
        current.resolved,
        current.targets,
        current.keepAddresses,
        current.settings,
      )
  }
  const subscription = listChanges.on(({ listID, observed }) => {
    if (!current?.resolved.includes(listID)) return
    if (!observed) observedForForecast.delete(listID)
    requestCurrent()
  })

  // Returning from another library tab must also invalidate observations that
  // can have changed without changing the selected list identifiers.
  useEventListener(window, 'focus', requestCurrent)

  const ask = useDebounceFn((next: Ask) => read(next, false), delay)

  // The server answers sorted by identifier and deduplicated, so a forecast is
  // found by the format it names rather than by the order it was asked for.
  const forTarget = (targetID: string): TargetForecast | null =>
    forecasts.value.find((forecast) => forecast.targetID === targetID) ?? null

  const attemptRead = async (next: Ask): Promise<Outcome> => {
    try {
      const answer = await previewComposition(
        next.composition,
        next.targets,
        next.keepAddresses,
        next.settings,
      )
      if (next.attempt !== issued) return 'silent'
      forecasts.value = answer
      failure.value = null
      return answer.some((row) => (row.incompleteLists?.length ?? 0) > 0)
        ? 'unread'
        : 'landed'
    } catch (reason) {
      if (next.attempt !== issued) return 'silent'
      forecasts.value = []
      listLimit.value = refusedProfileListLimit(reason)
      if (listLimit.value) return 'silent'
      const missingCoverage = unobserved(reason, next.settings)
      failure.value = missingCoverage ? 'coverage' : 'unavailable'
      return missingCoverage ? 'unread' : 'silent'
    }
  }

  const read = async (next: Ask, retried: boolean): Promise<void> => {
    try {
      const outcome = await attemptRead(next)
      // A draft that was already read once and still cannot be weighed is a
      // draft with unavailable coverage; never turn that refusal into zero.
      if (next.attempt !== issued || retried || outcome !== 'unread') return
      await observeThenRetry(next)
    } finally {
      if (next.attempt === issued) pending.value = false
    }
  }

  const observeThenRetry = async (next: Ask, all = false): Promise<void> => {
    const incomplete = new Set(
      forecasts.value.flatMap((row) => row.incompleteLists ?? []),
    )
    const pending = next.resolved.filter(
      (id) =>
        !observedForForecast.has(id) &&
        (all || incomplete.size === 0 || incomplete.has(id)),
    )
    // Everything in this draft has already been read once. Reading again would
    // answer the same way, so the screen simply stays quiet.
    if (pending.length === 0) return
    for (const id of pending) observedForForecast.add(id)
    observing.value = true
    try {
      // One failed source must not withhold the forecast the others allow, so
      // every read is awaited and none of them is decisive.
      await Promise.allSettled(pending.map((id) => refreshList(id)))
    } finally {
      observing.value = false
    }
    if (next.attempt === issued) await read(next, true)
    else if (current?.resolved.length) void ask(current)
  }

  /**
   * request schedules one read for the draft as it stands. A draft that
   * resolves to no list is not asked about at all — the endpoint refuses it,
   * and there is nothing to forecast.
   */
  const request = (
    composition: ProfileComposition,
    resolved: string[],
    targets: string[] = [],
    keepAddresses: string[] = [],
    settings: PreviewSettings = {},
  ): void => {
    issued += 1
    current = {
      attempt: issued,
      composition,
      resolved,
      targets,
      keepAddresses,
      settings,
    }
    listLimit.value = null
    failure.value = null
    pending.value = resolved.length > 0
    if (resolved.length === 0) {
      ask.cancel()
      forecasts.value = []
      return
    }
    // A read started now could finish before the source update and remain on
    // screen afterwards. The active observation will schedule the latest draft
    // once all its source attempts have settled.
    if (!observing.value) void ask(current)
  }

  // An explicit retry is new operator intent. Let it read the sources again;
  // the session guard above is only for automatic retries inside one attempt.
  const retry = (
    composition: ProfileComposition,
    resolved: string[],
    targets: string[] = [],
    keepAddresses: string[] = [],
    settings: PreviewSettings = {},
  ): void => {
    for (const id of resolved) observedForForecast.delete(id)
    request(composition, resolved, targets, keepAddresses, settings)
  }

  const refresh = async (
    composition: ProfileComposition,
    resolved: string[],
    targets: string[] = [],
    keepAddresses: string[] = [],
    settings: PreviewSettings = {},
  ): Promise<void> => {
    if (observing.value) return
    ask.cancel()
    issued += 1
    const next = {
      attempt: issued,
      composition,
      resolved,
      targets,
      keepAddresses,
      settings,
    }
    current = next
    listLimit.value = null
    failure.value = null
    pending.value = resolved.length > 0
    for (const id of resolved) observedForForecast.delete(id)
    try {
      await observeThenRetry(next, true)
    } finally {
      if (next.attempt === issued) pending.value = false
    }
  }

  const forget = (): void => {
    issued += 1
    current = null
    listLimit.value = null
    failure.value = null
    pending.value = false
    ask.cancel()
    forecasts.value = []
  }

  onScopeDispose(() => {
    subscription.off()
    forget()
  })

  return {
    forTarget,
    forecasts,
    forget,
    observing,
    pending,
    failure,
    listLimit,
    request,
    retry,
    refresh,
  }
}
