import { computed, ref, watch, type Ref } from 'vue'

import { cleanupRefusalKey } from '@/entities/device-cleanup/model/useDeviceCleanup'
import type { SavedFormatSettings } from '@/features/view-profile/model/useFormatSettings'
import {
  applyBuildResult,
  usePublishedProfile,
} from '@/entities/profile-build/model/publishedProfile'
import { useFreshCatalog } from '@/shared/model/useFreshCatalog'
import { useSurfacePreferences } from '@/shared/model/useSurfacePreferences'
import {
  loadArtifactContent,
  loadDiagnostics,
  type ArtifactContent,
  type DiagnosticRule,
} from '@/shared/api/artifacts'
import {
  loadCatalogCached,
  localizedTargetTitle,
  type Catalog,
  type TargetOption,
} from '@/shared/api/catalog'
import { useLocale } from '@/shared/i18n/useLocale'
import {
  loadDeployableTargets,
  type ConnectionRequirements,
  type DeployableTarget,
} from '@/shared/api/deploy'
import { loadDevices, type DeviceCard } from '@/shared/api/devices'
import {
  downloadProfileExport,
  loadExportFormats,
  type ExportFormat,
} from '@/shared/api/exports'
import {
  failureKind,
  RoutevaneAPIError,
  type FailureKind,
} from '@/shared/api/http'
import {
  archiveProfile,
  isArchived,
  loadProfile,
  refreshProfile,
  refusedProfileListLimit,
  restoreProfile,
  saveProfileRefreshInterval,
  updateProfile,
  type ProfileComposition,
  type ProfileListLimit,
  type RefreshInterval,
  type Schedule,
  type ProfileRecord,
} from '@/shared/api/profiles'
import {
  addOutput,
  buildOutput,
  reissueSubscription,
  removeOutput,
  setOutputDevice,
  type OutputCard,
} from '@/shared/api/outputs'

export type ProfileState = 'loading' | 'ready' | 'missing' | 'failed'
type ProfileDetail = Awaited<ReturnType<typeof loadProfile>>
type DeviceRegistry = Awaited<ReturnType<typeof loadDevices>>
export type AutomaticDeliveryCapability =
  'available' | 'unavailable' | 'unknown'
export type LoadState = 'idle' | 'loading' | 'ready' | 'failed'
export type WorkState =
  | 'idle'
  | 'saving'
  | 'adding'
  | 'binding'
  | 'rebuilding'
  | 'archiving'
  | 'reissuing'
  | 'removing'
  | 'write-failed'
  | 'saved-unpublished'
  | 'added-unpublished'
  | 'failed'

// Links reissued in this tab, keyed by output. A reissue answers with a link
// and nothing else, so it cannot be filed as a build; it is the same one-time
// secret, held in memory for the life of the tab and never anywhere else.
const reissuedLinks = ref<Record<string, string>>({})

/**
 * The message a refused action on one format states. Server English never
 * reaches the operator: a code the screen knows is named, an absent format is
 * a fact, and everything else is the common failure of that request.
 */
export const outputActionError = (error: unknown): string => {
  if (
    !(error instanceof RoutevaneAPIError) ||
    failureKind(error) === 'unreachable'
  )
    return 'failure.unreachable.body'
  if (error.code === 'profile_archived') return 'outputs.error.archived'
  if (error.code === 'subscription_not_issued')
    return 'outputs.reissue.error.notIssued'
  if (error.status === 404) return 'outputs.error.missing'
  // Removing what a format delivered stopped at a router; the format was not
  // retired and the reason names what to fix (ADR 0060).
  const cleanup = cleanupRefusalKey(error.code)
  return cleanup === '' ? 'error.unexpected' : cleanup
}

/**
 * One stored profile and the formats it publishes in. The server names its facts;
 * the fresh build this tab just finished adds what the server does not repeat —
 * the one-time subscription link and the build summary. Nothing is invented to
 * fill a gap: a fact the session does not hold is simply not stated.
 */
export const useProfileView = (profileID: () => string) => {
  const publishedProfile = usePublishedProfile()
  const preferences = useSurfacePreferences()
  const { locale } = useLocale()

  const state = ref<ProfileState>('loading')
  // What a failed first read was, so the screen words it by what happened.
  const failure = ref<FailureKind>('unreachable')
  const profile = ref<ProfileRecord | null>(null)
  const resolved = ref<string[]>([])
  const missingCategories = ref<string[]>([])
  const schedule = ref<Schedule | null>(null)
  const scheduleState = ref<'idle' | 'saving' | 'failed'>('idle')
  const requestedInterval = ref<RefreshInterval>('off')
  let scheduleRevision = 0
  watch(profileID, () => {
    scheduleRevision += 1
    scheduleState.value = 'idle'
  })
  const outputs = ref<OutputCard[]>([])
  const catalog = ref<Catalog | null>(null)
  const deployableIDs = ref<Set<string>>(new Set())
  const requirementsUnavailable = ref(false)
  const connectionRequirements = ref(new Map<string, ConnectionRequirements>())
  const secretStoreAvailable = ref<boolean | null>(null)
  const devices = ref<DeviceCard[]>([])
  let initializeRequest = 0
  // The profile whose detail the screen currently holds, and whether the last
  // read of it failed while that detail stayed on screen.
  let loadedID = ''
  const rereadFailed = ref(false)
  const selectedOutputID = ref('')
  const content = ref<ArtifactContent | null>(null)
  const contentState = ref<LoadState>('idle')
  const diagnostics = ref<DiagnosticRule[]>([])
  const diagnosticsState = ref<LoadState>('idle')
  const revealed = ref(false)
  const work = ref<WorkState>('idle')
  const refusedListLimit = ref<ProfileListLimit | null>(null)
  const addingTargetID = ref('')
  const failedBuildIDs = ref<string[]>([])
  const rebuildFailed = computed(() => failedBuildIDs.value.length > 0)
  const exportFormats = ref<ExportFormat[]>([])
  const exporting = ref('')
  const exportFailed = ref(false)

  const busy = computed(() =>
    [
      'saving',
      'adding',
      'binding',
      'rebuilding',
      'archiving',
      'reissuing',
      'removing',
    ].includes(work.value),
  )

  // An archived profile is fully readable and fully downloadable; what it no
  // longer accepts is change. The screen asks this once and every write is
  // disabled from the same answer, so no control can be left enabled against a
  // server that will refuse it.
  const archived = computed(
    () => profile.value !== null && isArchived(profile.value),
  )

  const selectedOutput = computed<OutputCard | null>(
    () =>
      outputs.value.find((output) => output.id === selectedOutputID.value) ??
      null,
  )
  const latest = computed(() => selectedOutput.value?.latest ?? null)
  const selectedAttempt = computed(
    () => selectedOutput.value?.lastAttempt ?? null,
  )
  const failedOutputs = computed(() =>
    outputs.value.filter((output) => output.lastAttempt?.status === 'failed'),
  )
  const affectedOutputs = computed(() =>
    outputs.value.filter(
      (output) =>
        failedBuildIDs.value.includes(output.id) ||
        output.lastAttempt?.status === 'failed',
    ),
  )
  const sessionBuild = computed(() =>
    selectedOutputID.value === ''
      ? null
      : publishedProfile.forOutput(selectedOutputID.value),
  )
  // The link belongs to the format. A build summary only describes the
  // specific file the server still identifies as current.
  const fresh = computed(() =>
    sessionBuild.value?.artifactID === latest.value?.id &&
    sessionBuild.value?.snapshotID === latest.value?.snapshotID
      ? sessionBuild.value
      : null,
  )
  const snapshotID = computed(() => latest.value?.snapshotID ?? '')
  const subscriptionURL = computed(
    () =>
      reissuedLinks.value[selectedOutputID.value] ??
      sessionBuild.value?.subscriptionURL ??
      '',
  )
  watch(
    [selectedOutputID, subscriptionURL],
    () => {
      revealed.value = false
    },
    { flush: 'sync' },
  )

  // What the profile publishes right now, as the server resolved it. The screen
  // never resolves references itself: a stale catalog copy would disagree with
  // the build.
  const listTitles = computed<string[]>(() => resolved.value.map(listTitle))

  // A target already bound to this profile is not offered again, and a target
  // hidden on the Targets screen stays out of the picker.
  const availableTargets = computed<TargetOption[]>(() => {
    const bound = new Set(outputs.value.map((output) => output.targetID))
    return (catalog.value?.targets ?? []).filter(
      (target) =>
        !bound.has(target.id) &&
        !preferences.hiddenTargets.value.includes(target.id),
    )
  })

  const targetGroups = computed<{ kind: string; targets: TargetOption[] }[]>(
    () =>
      (['router', 'app'] as const)
        .map((kind) => ({
          kind,
          targets: availableTargets.value.filter(
            (target) => target.kind === kind,
          ),
        }))
        .filter((group) => group.targets.length > 0),
  )

  // Formats that are not on this profile yet but are kept out of the picker by
  // the operator's own choice in Settings: what an empty picker says depends
  // on whether anything was merely hidden.
  const hiddenTargetCount = computed<number>(() => {
    const bound = new Set(outputs.value.map((output) => output.targetID))
    return (catalog.value?.targets ?? []).filter(
      (target) =>
        !bound.has(target.id) &&
        preferences.hiddenTargets.value.includes(target.id),
    ).length
  })

  const deployable = (output: OutputCard): boolean =>
    output.latest !== null && deployableIDs.value.has(output.targetID)

  // Consent can survive a copied database while the operating system's stored
  // password cannot. Check current requirements and platform support separately
  // from that flag; neither condition limits a manual send with its own password.
  const automaticDelivery = (
    device: DeviceCard,
  ): AutomaticDeliveryCapability => {
    const requirements = connectionRequirements.value.get(device.targetID)
    if (!device.deployable || requirements === undefined) return 'unknown'
    if (!requirements.needsCredential) return 'available'
    if (secretStoreAvailable.value === null) return 'unknown'
    return secretStoreAvailable.value ? 'available' : 'unavailable'
  }

  const targetOption = (targetID: string): TargetOption | null =>
    catalog.value?.targets.find((target) => target.id === targetID) ?? null

  /**
   * What to call a format on this screen. The catalog answers in the reader's
   * language where it can; an output whose target has since left the catalog
   * keeps the title stored with it rather than showing an identifier.
   */
  const targetTitle = (targetID: string, fallback = ''): string =>
    localizedTargetTitle(
      targetOption(targetID),
      locale.value,
      fallback === '' ? targetID : fallback,
    )

  const outputTitle = (output: OutputCard): string =>
    targetTitle(output.targetID, output.targetTitle)

  const ruleCount = computed(() => fresh.value?.ruleCount ?? 0)
  const partialCoverageCount = computed(() =>
    fresh.value !== null && fresh.value.partialCoverage
      ? fresh.value.partialCoverageCount
      : 0,
  )
  const degradedSources = computed<string[]>(
    () => fresh.value?.degradedSources ?? [],
  )
  const stale = computed(
    () =>
      fresh.value?.stale === true ||
      (latest.value !== null &&
        (failedBuildIDs.value.includes(selectedOutputID.value) ||
          selectedAttempt.value?.status === 'failed')),
  )

  // The link is masked until asked for, so a screen left open on a desk does
  // not display a working secret.
  const maskedSubscription = computed(() => {
    if (subscriptionURL.value === '') return ''
    try {
      const url = new URL(subscriptionURL.value)
      return `${url.origin}/v1/subscriptions/${'•'.repeat(12)}`
    } catch {
      return '•'.repeat(24)
    }
  })

  const lineCount = computed(() => {
    const text = content.value?.text
    if (text === undefined || text === '') return 0
    return text.trimEnd().split('\n').length
  })

  const rulesByList = computed<{ id: string; count: number }[]>(() => {
    const counts = new Map<string, number>()
    for (const rule of diagnostics.value) {
      if (rule.excluded) continue
      counts.set(rule.listID, (counts.get(rule.listID) ?? 0) + 1)
    }
    return [...counts.entries()]
      .map(([id, count]) => ({ count, id }))
      .sort((left, right) => left.id.localeCompare(right.id))
  })

  // Whether this read refreshes the profile already on screen. Only the first
  // read of a profile is a loading state, and only it starts from nothing.
  const beginRead = (id: string): boolean => {
    const reread =
      state.value === 'ready' && loadedID === id && profile.value !== null
    if (!reread) {
      state.value = 'loading'
      rereadFailed.value = false
      devices.value = []
      connectionRequirements.value = new Map()
      secretStoreAvailable.value = null
    }
    return reread
  }

  // A capability claim is never carried past a read that failed to confirm it:
  // automatic delivery falls back to unknown, while the devices already listed
  // stay on screen.
  const applyDelivery = (
    deployables: PromiseSettledResult<DeployableTarget[]>,
    registry: PromiseSettledResult<DeviceRegistry>,
  ): void => {
    requirementsUnavailable.value = deployables.status === 'rejected'
    if (deployables.status === 'fulfilled') {
      deployableIDs.value = new Set(
        deployables.value.map((entry) => entry.targetID),
      )
      connectionRequirements.value = new Map(
        deployables.value.map((entry) => [entry.targetID, entry.requirements]),
      )
    } else {
      deployableIDs.value = new Set()
      connectionRequirements.value = new Map()
    }
    if (registry.status === 'fulfilled') {
      devices.value = registry.value.devices
      secretStoreAvailable.value = registry.value.secretStoreAvailable
    } else {
      secretStoreAvailable.value = null
    }
  }

  const applyDetail = (detail: ProfileDetail, revision: number): void => {
    rereadFailed.value = false
    profile.value = detail.profile
    resolved.value = detail.resolved
    missingCategories.value = detail.missingCategories
    if (revision === scheduleRevision && scheduleState.value !== 'saving')
      schedule.value = detail.schedule
    replaceOutputs(detail.outputs)
    state.value = 'ready'
  }

  const replaceOutputs = (next: OutputCard[]): void => {
    outputs.value = next
    if (!outputs.value.some((output) => output.id === selectedOutputID.value)) {
      selectedOutputID.value =
        outputs.value.find((output) => output.latest !== null)?.id ??
        outputs.value[0]?.id ??
        ''
    }
  }

  /**
   * initialize reads the profile and everything its facets show. Every write on
   * this screen reads the profile again, and that read keeps the page it
   * refreshes mounted — the facets not on show hold the operator's unsaved
   * drafts — replacing values as they arrive. A re-read that fails leaves the
   * last confirmed profile on screen and says so; only a profile the server no
   * longer has stops being shown.
   */
  const initialize = async (): Promise<void> => {
    const request = ++initializeRequest
    const id = profileID()
    const revision = scheduleRevision
    const reread = beginRead(id)
    const [detail, loadedCatalog, deployables, formats, registry] =
      await Promise.allSettled([
        loadProfile(id),
        loadCatalogCached(),
        loadDeployableTargets(),
        loadExportFormats(),
        loadDevices(),
      ])
    if (request !== initializeRequest || id !== profileID()) return
    if (loadedCatalog.status === 'fulfilled')
      catalog.value = loadedCatalog.value
    applyDelivery(deployables, registry)
    if (formats.status === 'fulfilled') exportFormats.value = formats.value
    if (detail.status === 'fulfilled') {
      loadedID = id
      applyDetail(detail.value, revision)
      return
    }
    // A profile the server has never heard of (404) is a different fact from a
    // profile the server cannot answer for right now: only the first is
    // "missing". Everything else — 5xx, a network failure, a contract the
    // client cannot decode — leaves the profile possibly still there, so the
    // screen offers retry instead of "not found".
    const missing =
      detail.reason instanceof RoutevaneAPIError && detail.reason.status === 404
    if (reread && !missing) rereadFailed.value = true
    else if (missing) state.value = 'missing'
    else {
      failure.value = failureKind(detail.reason)
      state.value = 'failed'
    }
  }

  // Bumped whenever the loaded detail is discarded (a new output picked, or a
  // mutation about to re-fetch). A load-in-flight from before the bump is for
  // an output the screen no longer shows: loadOnce checks this at resolution
  // time so that late answer is dropped instead of overwriting the state of
  // whatever is selected now.
  const detailRequestKey = ref(0)

  const selectOutput = (id: string): void => {
    if (id === selectedOutputID.value) return
    selectedOutputID.value = id
  }

  const forgetLoadedDetail = (): void => {
    detailRequestKey.value += 1
    content.value = null
    contentState.value = 'idle'
    diagnostics.value = []
    diagnosticsState.value = 'idle'
  }

  watch(
    [selectedOutputID, () => latest.value?.id, snapshotID],
    forgetLoadedDetail,
    { flush: 'sync' },
  )

  // The one loading automaton both content and diagnostics run: guard while
  // already loading or loaded, mark loading, fetch, and land on 'ready' or
  // 'failed' — but only if nothing has forgotten this detail meanwhile.
  const loadOnce = async <T>(
    loadState: Ref<LoadState>,
    fetcher: () => Promise<T>,
    assign: (value: T) => void,
  ): Promise<void> => {
    if (loadState.value === 'loading' || loadState.value === 'ready') return
    loadState.value = 'loading'
    const key = detailRequestKey.value
    try {
      const value = await fetcher()
      if (detailRequestKey.value !== key) return
      assign(value)
      loadState.value = 'ready'
    } catch {
      if (detailRequestKey.value !== key) return
      loadState.value = 'failed'
    }
  }

  const openContent = async (): Promise<void> => {
    if (latest.value === null) return
    const artifactID = latest.value.id
    await loadOnce(
      contentState,
      () => loadArtifactContent(artifactID),
      (value) => {
        content.value = value
      },
    )
  }

  const openDiagnostics = async (): Promise<void> => {
    if (snapshotID.value === '') return
    const id = snapshotID.value
    await loadOnce(
      diagnosticsState,
      () => loadDiagnostics(id),
      (value) => {
        diagnostics.value = value
      },
    )
  }

  /**
   * publish refreshes the profile once and rebuilds the outputs named. A failure
   * never removes a published file — the previous artifact stays and the screen
   * says the shown file is the previous verified one.
   */
  const publish = async (ids: string[]): Promise<boolean> => {
    if (ids.length === 0) return true
    try {
      await refreshProfile(profileID())
    } catch {
      failedBuildIDs.value = ids
      return false
    }
    const failed: string[] = []
    for (const id of ids) {
      try {
        const built = await buildOutput(id)
        initializeRequest++
        const output = outputs.value.find((entry) => entry.id === id)
        if (output) applyBuildResult(output, built)
        publishedProfile.publish({
          ...built,
          stale: false,
          subscriptionURL:
            built.subscriptionURL ||
            publishedProfile.forOutput(id)?.subscriptionURL ||
            '',
        })
      } catch {
        failed.push(id)
      }
    }
    failedBuildIDs.value = failed
    return failed.length === 0
  }

  const rebuild = async (): Promise<void> => {
    if (busy.value || outputs.value.length === 0) return
    work.value = 'rebuilding'
    failedBuildIDs.value = []
    const done = await publish(outputs.value.map((output) => output.id))
    forgetLoadedDetail()
    await initialize()
    work.value = done ? 'idle' : 'failed'
  }

  /** rebuildOutput refreshes the profile and rebuilds one format only. */
  const rebuildOutput = async (outputID: string): Promise<boolean> => {
    if (busy.value || archived.value) return false
    work.value = 'rebuilding'
    failedBuildIDs.value = []
    const done = await publish([outputID])
    forgetLoadedDetail()
    await initialize()
    work.value = done ? 'idle' : 'failed'
    return done
  }

  /**
   * reissue withdraws a format's link and shows its replacement once, exactly
   * as a first publication does. Its answer is a message key on refusal, or
   * null once the new link is on screen.
   */
  const reissue = async (outputID: string): Promise<string | null> => {
    if (busy.value) return 'error.unexpected'
    work.value = 'reissuing'
    try {
      const link = await reissueSubscription(outputID)
      reissuedLinks.value = { ...reissuedLinks.value, [outputID]: link }
      selectOutput(outputID)
      return null
    } catch (error) {
      return outputActionError(error)
    } finally {
      work.value = 'idle'
    }
  }

  /**
   * remove retires one format for good (ADR 0051). The profile is read again,
   * because the format, its link and its binding are gone from the server.
   */
  const remove = async (
    outputID: string,
    removeFromDevices = false,
  ): Promise<string | null> => {
    if (busy.value) return 'error.unexpected'
    work.value = 'removing'
    try {
      await removeOutput(outputID, removeFromDevices)
    } catch (error) {
      work.value = 'idle'
      return outputActionError(error)
    }
    failedBuildIDs.value = failedBuildIDs.value.filter((id) => id !== outputID)
    replaceOutputs(outputs.value.filter((output) => output.id !== outputID))
    reissuedLinks.value = Object.fromEntries(
      Object.entries(reissuedLinks.value).filter(([id]) => id !== outputID),
    )
    forgetLoadedDetail()
    await initialize()
    work.value = 'idle'
    return null
  }

  /**
   * save stores a new name and composition and republishes every output, so a
   * saved profile and its files never quietly disagree.
   */
  const save = async (
    name: string,
    composition: ProfileComposition,
  ): Promise<boolean> => {
    if (busy.value || profile.value === null) return false
    work.value = 'saving'
    refusedListLimit.value = null
    failedBuildIDs.value = []
    try {
      const saved = await updateProfile(profileID(), name, composition)
      initializeRequest++
      profile.value = saved
    } catch (reason) {
      refusedListLimit.value = refusedProfileListLimit(reason)
      work.value = refusedListLimit.value ? 'idle' : 'write-failed'
      // Re-read membership only. A refusal never retries the write or runs
      // the publication steps for a composition the service did not save.
      if (refusedListLimit.value) void catalogRefresh.retry()
      return false
    }
    const done = await publish(outputs.value.map((output) => output.id))
    forgetLoadedDetail()
    await initialize()
    work.value = done ? 'idle' : 'saved-unpublished'
    return true
  }

  /**
   * setSchedule records this profile's own refresh rule. It does not refresh: the
   * operator chose when, not now, and refreshing on the click would be a second
   * unrequested trip to the network.
   */
  const setSchedule = async (interval: RefreshInterval): Promise<boolean> => {
    if (scheduleState.value === 'saving' || archived.value) return false
    const id = profileID()
    scheduleRevision += 1
    requestedInterval.value = interval
    scheduleState.value = 'saving'
    try {
      const saved = await saveProfileRefreshInterval(id, interval)
      if (profileID() !== id) return false
      schedule.value = saved
      scheduleState.value = 'idle'
      return true
    } catch {
      if (profileID() === id) scheduleState.value = 'failed'
      return false
    }
  }

  const retrySchedule = (): Promise<boolean> =>
    setSchedule(requestedInterval.value)

  /**
   * setArchived takes the profile off the shelf or puts it back. Neither direction
   * refreshes or rebuilds: archiving must not touch the file subscribers are
   * receiving, and restoring returns the profile exactly as it left.
   */
  const setArchived = async (next: boolean): Promise<boolean> => {
    if (busy.value || profile.value === null) return false
    work.value = 'archiving'
    try {
      profile.value = await (next
        ? archiveProfile(profileID())
        : restoreProfile(profileID()))
      if (next) scheduleState.value = 'idle'
      await initialize()
      work.value = 'idle'
      return true
    } catch {
      work.value = 'write-failed'
      await initialize()
      return false
    }
  }

  /**
   * bind adds a format to this profile and publishes it at once, because a format
   * with no file is a promise the screen cannot keep. The subscription URL it
   * returns is shown once and never read back.
   */
  const bind = async (targetID: string): Promise<boolean> => {
    if (busy.value || archived.value) return false
    addingTargetID.value = targetID
    work.value = 'adding'
    failedBuildIDs.value = []
    let outputID: string
    try {
      const created = await addOutput(profileID(), targetID)
      outputID = created.output.id
      // The new format exists even if publication or the follow-up read
      // fails. Keep it selectable and exclude it from the add menu.
      initializeRequest++
      const target = targetOption(targetID)
      if (!outputs.value.some((entry) => entry.id === outputID))
        outputs.value.push({
          ...created.output,
          targetTitle: target?.title ?? '',
          targetKind: target?.kind ?? '',
          fileExtension: target?.fileExtension ?? '',
          createdAt: '',
          deviceName: '',
          keepAddressesAvailable: false,
          latest: null,
          lastAttempt: null,
          lastDelivery: null,
          latestDelivery: null,
          latestFailure: null,
        })
    } catch {
      await initialize()
      work.value = 'write-failed'
      return false
    }
    const done = await publish([outputID])
    await initialize()
    if (outputs.value.some((output) => output.id === outputID))
      selectOutput(outputID)
    work.value = done ? 'idle' : 'added-unpublished'
    return true
  }

  const settingsSaved = ({
    id,
    ...settings
  }: SavedFormatSettings): Promise<void> => {
    const output = outputs.value.find((entry) => entry.id === id)
    if (output) Object.assign(output, settings)
    return initialize()
  }

  // A confirmed binding is authoritative even when the following profile
  // read stalls or fails. Reopening Send must never restore the old recipient.
  const deviceBound = (outputID: string, deviceID: string): Promise<void> => {
    const output = outputs.value.find((entry) => entry.id === outputID)
    if (output) {
      output.deviceID = deviceID
      output.deviceName =
        devices.value.find((device) => device.id === deviceID)?.name ?? ''
    }
    return initialize()
  }

  const bindDevice = async (
    outputID: string,
    deviceID: string,
  ): Promise<boolean> => {
    if (busy.value) return false
    work.value = 'binding'
    try {
      await setOutputDevice(outputID, deviceID)
      await deviceBound(outputID, deviceID)
      work.value = 'idle'
      return true
    } catch {
      work.value = 'write-failed'
      return false
    }
  }

  const download = async (formatID: string): Promise<boolean> => {
    if (exporting.value !== '') return false
    exporting.value = formatID
    exportFailed.value = false
    try {
      await downloadProfileExport(profileID(), formatID)
      return true
    } catch {
      exportFailed.value = true
      return false
    } finally {
      exporting.value = ''
    }
  }

  const reveal = (): void => {
    if (subscriptionURL.value !== '') revealed.value = true
  }

  const listTitle = (id: string): string =>
    catalog.value?.listDetails.find((detail) => detail.id === id)?.title ?? id

  /**
   * registerCatalog replaces the whole copy this screen holds rather than
   * patching it: a membership change reaches lists, categories and the
   * profiles that follow them at once, and this screen owns exactly one copy of
   * that fact. Editing a profile writes nothing global (ADR 0029), so the change
   * always came from «Списки» in another tab.
   */
  const registerCatalog = (next: Catalog): void => {
    refusedListLimit.value = null
    catalog.value = next
  }

  const catalogRefresh = useFreshCatalog(
    registerCatalog,
    () => busy.value,
    profileID,
  )

  return {
    catalogRefresh,
    addingTargetID,
    affectedOutputs,
    archived,
    automaticDelivery,
    availableTargets,
    bind,
    bindDevice,
    busy,
    catalog,
    content,
    contentState,
    degradedSources,
    deployable,
    deviceBound,
    devices,
    requirementsUnavailable,
    registryUnavailable: computed(() => secretStoreAvailable.value === null),
    diagnostics,
    diagnosticsState,
    download,
    exportFailed,
    exportFormats,
    exporting,
    failedOutputs,
    failure,
    fresh,
    initialize,
    latest,
    lineCount,
    profile,
    maskedSubscription,
    missingCategories,
    schedule,
    scheduleState,
    retrySchedule,
    setSchedule,
    settingsSaved,
    openContent,
    openDiagnostics,
    outputs,
    outputTitle,
    resolved,
    refusedListLimit,
    partialCoverageCount,
    rebuild,
    rebuildFailed,
    rebuildOutput,
    reissue,
    remove,
    registerCatalog,
    rereadFailed,
    reveal,
    revealed,
    ruleCount,
    rulesByList,
    save,
    selectedOutput,
    selectedAttempt,
    selectedOutputID,
    selectOutput,
    listTitle,
    listTitles,
    setArchived,
    snapshotID,
    stale,
    state,
    subscriptionURL,
    hiddenTargetCount,
    targetGroups,
    targetTitle,
    work,
  }
}
