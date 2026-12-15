import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import {
  usePublishedProfile,
  type FreshBuild,
} from '@/entities/profile-build/model/publishedProfile'

import { useProfileView } from '@/features/view-profile/model/useProfileView'
import { invalidateCatalogCache } from '@/shared/api/catalog'

const PROFILE_ID = 'profile-1'
const OUTPUT_A = 'output-a'
const OUTPUT_B = 'output-b'
const ARTIFACT_A = 'artifact-a'
const ARTIFACT_B = 'artifact-b'

const json = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const outputCard = (id: string, artifactID: string, snapshotID: string) => ({
  id,
  target_id: `${id}-target`,
  target_title: `${id} target`,
  target_kind: 'router',
  file_extension: 'bat',
  created_at: '2026-08-20T12:00:00Z',
  latest: {
    id: artifactID,
    snapshot_id: snapshotID,
    size_bytes: 10,
    content_type: 'text/plain',
    content_created_at: '2026-08-20T12:00:00Z',
  },
})

const buildPayload = (id: string, artifactID: string) => ({
  output: {
    id,
    list_id: PROFILE_ID,
    target_id: `${id}-target`,
  },
  snapshot: { id: `snapshot-${id}` },
  artifact: {
    id: artifactID,
    artifact_hash: 'd'.repeat(64),
    content_created_at: '2026-08-20T12:00:00Z',
    validation_status: 'valid',
    status: 'published',
    renderer_id: 'test-renderer',
    renderer_version: '1.0.0',
    content_type: 'text/plain',
  },
  summary: {
    rule_count: 1,
    partial_coverage: false,
    partial_coverage_count: 0,
    content_created_at: '2026-08-20T12:00:00Z',
    validation_status: 'valid',
    status: 'published',
  },
})

const profileDetailPayload = () => ({
  profile: {
    id: PROFILE_ID,
    name: 'Список для проверки',
    lists: [],
    categories: [],
    exclusions: [],
    refresh_interval: '',
    last_refreshed_at: '',
    last_refresh_failed: false,
    archived_at: '',
    created_at: '2026-08-20T12:00:00Z',
    updated_at: '2026-08-20T12:00:00Z',
  },
  outputs: [
    outputCard(OUTPUT_A, ARTIFACT_A, 'snapshot-a'),
    outputCard(OUTPUT_B, ARTIFACT_B, 'snapshot-b'),
  ],
  resolved: [],
  missing_categories: [],
  schedule: {
    interval: '',
    effective: 'off',
    follows_default: true,
    last_refreshed_at: '',
    last_refresh_failed: false,
    next_refresh_at: '',
  },
})

const emptyCatalogAndDeployables = (): void => {
  fetchMock.mockResolvedValueOnce(
    json({ lists: [], list_details: [], categories: [] }),
  )
  fetchMock.mockResolvedValueOnce(json({ targets: [] }))
  fetchMock.mockResolvedValueOnce(json({ targets: [] }))
}

/** The four requests `initialize()` fires, in the order it fires them. */
const queueInitializeFetches = (profile: Response | Error): void => {
  if (profile instanceof Error) {
    fetchMock.mockRejectedValueOnce(profile)
  } else {
    fetchMock.mockResolvedValueOnce(profile)
  }
  emptyCatalogAndDeployables()
}

const deferred = <T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
} => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  // The session-scoped catalog copy must not leak between tests: each test
  // stages its own server answers.
  invalidateCatalogCache()
})

describe('initialize', () => {
  // A profile the server has genuinely never heard of, versus a list that
  // cannot answer right now, are different facts to an operator: only the
  // first should read "not found" with no way back in. Everything else must
  // land on 'failed', where ProfileView.vue renders a working retry button.
  it('reads a 404 as the list not existing, not as the service being down', async () => {
    queueInitializeFetches(json({ error: 'list not found' }, 404))
    const view = useProfileView(() => PROFILE_ID)

    await view.initialize()

    expect(view.state.value).toBe('missing')
  })

  it('reads a 5xx as the service being unavailable, not as the list not existing', async () => {
    queueInitializeFetches(json({ error: 'internal' }, 500))
    const view = useProfileView(() => PROFILE_ID)

    await view.initialize()

    expect(view.state.value).toBe('failed')
  })

  it('reads a network failure as the service being unavailable', async () => {
    queueInitializeFetches(new TypeError('Failed to fetch'))
    const view = useProfileView(() => PROFILE_ID)

    await view.initialize()

    expect(view.state.value).toBe('failed')
  })

  it('recovers to ready once the service answers again', async () => {
    queueInitializeFetches(json({ error: 'internal' }, 500))
    const view = useProfileView(() => PROFILE_ID)
    await view.initialize()
    expect(view.state.value).toBe('failed')

    queueInitializeFetches(json(profileDetailPayload()))
    await view.initialize()

    expect(view.state.value).toBe('ready')
  })
})

describe('confirmed writes during a failed profile refresh', () => {
  const loaded = async () => {
    const view = useProfileView(() => PROFILE_ID)
    queueInitializeFetches(json(profileDetailPayload()))
    await view.initialize()
    fetchMock.mockImplementation(async () => json({}, 503))
    return view
  }

  it('keeps both archiving and restoring when each subsequent read fails', async () => {
    const view = await loaded()
    const { profile } = profileDetailPayload()
    fetchMock.mockResolvedValueOnce(
      json({ profile: { ...profile, archived_at: profile.updated_at } }),
    )
    expect(await view.setArchived(true)).toBe(true)
    expect(view.archived.value).toBe(true)
    expect(view.rereadFailed.value).toBe(true)
    fetchMock.mockResolvedValueOnce(json({ profile }))
    expect(await view.setArchived(false)).toBe(true)
    expect(view.archived.value).toBe(false)
    expect(view.rereadFailed.value).toBe(true)
  })

  it('rereads only the catalog when a live collection grows during a save', async () => {
    const view = await loaded()
    const profile = view.profile.value
    fetchMock.mockClear()
    fetchMock.mockResolvedValueOnce(
      json(
        {
          error: 'operation failed',
          code: 'profile_priority_limit',
          projected_lists: 130,
          maximum_lists: 128,
        },
        422,
      ),
    )
    expect(
      await view.save('Family', {
        categories: ['one', 'two'],
        lists: [],
        exclusions: [],
        listDomains: {},
        priority: ['a'],
      }),
    ).toBe(false)
    expect(view.profile.value).toBe(profile)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `/v1/profiles/${PROFILE_ID}/update`,
      '/v1/lists',
      '/v1/targets',
    ])
    expect(view.refusedListLimit.value).toEqual({
      projected: 130,
      maximum: 128,
    })
    expect(view.work.value).toBe('idle')
  })

  it('uses the newly built file and snapshot before another profile read succeeds', async () => {
    const view = await loaded()
    fetchMock.mockResolvedValueOnce(json({ refresh: [] }))
    fetchMock.mockResolvedValueOnce(
      json(buildPayload(OUTPUT_A, 'artifact-next')),
    )
    expect(await view.rebuildOutput(OUTPUT_A)).toBe(true)
    expect(view.latest.value?.id).toBe('artifact-next')
    expect(view.latest.value?.sizeBytes).toBeNull()
    expect(view.snapshotID.value).toBe('snapshot-output-a')
    expect(view.rereadFailed.value).toBe(true)
    fetchMock.mockResolvedValueOnce(new Response('fresh'))
    await view.openContent()
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/v1/artifacts/artifact-next')
    expect(view.content.value?.text).toBe('fresh')
  })

  it('preserves the publication date and size when republishing the same file', async () => {
    const view = await loaded()
    const publishedAt = '2026-09-01T00:00:00Z'
    view.latest.value!.builtAt = publishedAt
    fetchMock.mockResolvedValueOnce(json({ refresh: [] }))
    fetchMock.mockResolvedValueOnce(json(buildPayload(OUTPUT_A, ARTIFACT_A)))
    expect(await view.rebuildOutput(OUTPUT_A)).toBe(true)
    expect(view.latest.value?.builtAt).toBe(publishedAt)
    expect(view.latest.value?.sizeBytes).toBe(10)
  })

  it('retains each confirmed setting on its own format through failed reads', async () => {
    const view = await loaded()
    const first = view.outputs.value[0]!
    const second = view.outputs.value[1]!
    const original = { ...second }
    await view.settingsSaved({ id: OUTPUT_A, fqdnGroupPrefix: 'home' })
    expect(first.fqdnGroupPrefix).toBe('home')
    expect(first.keepAddresses).toBe(false)
    await view.settingsSaved({
      id: OUTPUT_A,
      keepAddresses: true,
      fqdnRejectLists: ['one'],
    })
    expect(view.rereadFailed.value).toBe(true)
    expect(view.outputs.value).toEqual([
      expect.objectContaining({
        id: OUTPUT_A,
        fqdnGroupPrefix: 'home',
        keepAddresses: true,
        fqdnRejectLists: ['one'],
      }),
      original,
    ])
    await view.settingsSaved({
      id: OUTPUT_A,
      keepAddresses: false,
      fqdnRejectLists: [],
    })
    expect(view.outputs.value[0]).toMatchObject({
      fqdnGroupPrefix: 'home',
      keepAddresses: false,
      fqdnRejectLists: [],
    })
  })

  it('retains a new format and its confirmed file even without a detail response', async () => {
    const view = await loaded()
    const built = buildPayload('third', 'artifact-third')
    fetchMock.mockResolvedValueOnce(json({ output: built.output }))
    fetchMock.mockResolvedValueOnce(json({ refresh: [] }))
    fetchMock.mockResolvedValueOnce(json(built))
    expect(await view.bind('third-target')).toBe(true)
    expect(view.selectedOutput.value?.targetID).toBe('third-target')
    expect(view.latest.value?.id).toBe('artifact-third')
    expect(view.outputs.value).toHaveLength(3)
    expect(view.rereadFailed.value).toBe(true)
  })

  it('retires the selected format and leaves the next file available', async () => {
    const view = await loaded()
    fetchMock.mockResolvedValueOnce(
      json({ id: OUTPUT_A, removed_at: '2026-10-01T00:00:00Z' }),
    )
    expect(await view.remove(OUTPUT_A)).toBeNull()
    expect(view.outputs.value.map((item) => item.id)).toEqual([OUTPUT_B])
    expect(view.latest.value?.id).toBe(ARTIFACT_B)
    expect(view.rereadFailed.value).toBe(true)
  })

  it('uses the confirmed destination on the affected format alone', async () => {
    const view = await loaded()
    fetchMock.mockResolvedValueOnce(
      json({
        output: {
          id: OUTPUT_A,
          list_id: PROFILE_ID,
          target_id: OUTPUT_A + '-target',
          device_id: 'router',
        },
      }),
    )
    expect(await view.bindDevice(OUTPUT_A, 'router')).toBe(true)
    expect(view.outputs.value.map((item) => item.deviceID)).toEqual([
      'router',
      '',
    ])
    expect(view.rereadFailed.value).toBe(true)
  })

  it('remembers the saved composition and name even if publication also fails', async () => {
    const view = await loaded()
    const { profile } = profileDetailPayload()
    fetchMock.mockResolvedValueOnce(
      json({ profile: { ...profile, name: 'Changed', lists: ['youtube'] } }),
    )
    expect(
      await view.save('Changed', {
        lists: ['youtube'],
        categories: [],
        exclusions: [],
        priority: [],
        listDomains: {},
      }),
    ).toBe(true)
    expect(view.profile.value?.name).toBe('Changed')
    expect(view.profile.value?.lists).toEqual(['youtube'])
    expect(view.rereadFailed.value).toBe(true)
  })
})

describe('openContent race with output selection', () => {
  it('uses the current snapshot and file after another tab publishes the same output', async () => {
    const published = usePublishedProfile()
    published.clear()
    const scope = effectScope()
    const view = scope.run(() => useProfileView(() => PROFILE_ID))!
    const first = profileDetailPayload()
    first.outputs[0]!.latest.snapshot_id = 'snapshot-output-a'
    queueInitializeFetches(json(first))
    await view.initialize()
    const subscription =
      window.location.origin + '/v1/subscriptions/rv1.fixture'
    fetchMock.mockResolvedValueOnce(json({ refresh: [] }))
    fetchMock.mockResolvedValueOnce(
      json({
        ...buildPayload(OUTPUT_A, ARTIFACT_A),
        subscription_url: subscription,
      }),
    )
    queueInitializeFetches(json(first))
    expect(await view.rebuildOutput(OUTPUT_A)).toBe(true)
    fetchMock.mockResolvedValueOnce(new Response('old bytes'))
    await view.openContent()
    expect(view.content.value?.text).toBe('old bytes')
    const changed = profileDetailPayload()
    changed.outputs[0] = outputCard(OUTPUT_A, 'artifact-new', 'snapshot-new')
    queueInitializeFetches(json(changed))
    await view.initialize()
    expect(view.snapshotID.value).toBe('snapshot-new')
    expect(view.subscriptionURL.value).toBe(subscription)
    fetchMock.mockResolvedValueOnce(new Response('new bytes'))
    await view.openContent()
    expect(view.content.value?.text).toBe('new bytes')
    fetchMock.mockResolvedValueOnce(
      json({ routing_plan: { rules: [], excluded: [] } }),
    )
    await view.openDiagnostics()
    expect(fetchMock.mock.calls.map(([url]) => url)).toContain(
      '/v1/snapshots/snapshot-new',
    )
    scope.stop()
    published.clear()
  })

  // openContent() and selectOutput() both touch content/contentState.
  // A response that lands after the operator has already moved on to a
  // different output must be dropped, not written over the newly selected
  // output's (idle) state.
  it('does not let a stale content response overwrite the state after switching output', async () => {
    queueInitializeFetches(json(profileDetailPayload()))
    const view = useProfileView(() => PROFILE_ID)
    await view.initialize()
    expect(view.selectedOutputID.value).toBe(OUTPUT_A)

    const staleResponse = deferred<Response>()
    fetchMock.mockImplementationOnce(() => staleResponse.promise)

    const openPromise = view.openContent()
    expect(view.contentState.value).toBe('loading')

    // The operator picks a different output before output A's file arrives.
    view.selectOutput(OUTPUT_B)
    expect(view.contentState.value).toBe('idle')
    expect(view.content.value).toBeNull()

    // Output A's file now arrives, late.
    staleResponse.resolve(
      new Response('stale contents for output A', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      }),
    )
    await openPromise

    expect(view.contentState.value).toBe('idle')
    expect(view.content.value).toBeNull()
    expect(view.selectedOutputID.value).toBe(OUTPUT_B)
  })

  it('loads content normally for the output currently selected', async () => {
    queueInitializeFetches(json(profileDetailPayload()))
    const view = useProfileView(() => PROFILE_ID)
    await view.initialize()

    fetchMock.mockResolvedValueOnce(
      new Response('contents for output A', {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      }),
    )
    await view.openContent()

    expect(view.contentState.value).toBe('ready')
    expect(view.content.value?.text).toBe('contents for output A')
  })
})

describe('rebuild', () => {
  it('continues with the remaining outputs when one build fails', async () => {
    queueInitializeFetches(json(profileDetailPayload()))
    const view = useProfileView(() => PROFILE_ID)
    await view.initialize()

    fetchMock.mockResolvedValueOnce(json({ refresh: [] }))
    fetchMock.mockResolvedValueOnce(
      json(
        {
          error: 'projected rules exceed the target limit',
          code: 'rule_limit',
          projected_rules: 1152,
          maximum_rules: 1024,
        },
        422,
      ),
    )
    fetchMock.mockResolvedValueOnce(json(buildPayload(OUTPUT_B, ARTIFACT_B)))
    queueInitializeFetches(json(profileDetailPayload()))

    await view.rebuild()

    const requested = fetchMock.mock.calls.map(([url]) => String(url))
    expect(requested).toContain(`/v1/outputs/${OUTPUT_A}/build`)
    expect(requested).toContain(`/v1/outputs/${OUTPUT_B}/build`)
    expect(view.rebuildFailed.value).toBe(true)
    expect(view.affectedOutputs.value.map((output) => output.id)).toEqual([
      OUTPUT_A,
    ])
    expect(view.work.value).toBe('failed')
    expect(view.stale.value).toBe(true)
    view.selectOutput(OUTPUT_B)
    expect(view.stale.value).toBe(false)
  })
})

it('requires a new reveal when the selected output or its subscription changes', () => {
  const published = usePublishedProfile()
  published.clear()
  const build = (id: string, revision = 'first'): FreshBuild => ({
    output: {
      id,
      profileID: PROFILE_ID,
      targetID: 'keenetic',
      deviceID: '',
      keepAddresses: false,
    },
    subscriptionURL: `http://example.test/${id}/${revision}`,
    artifactID: `artifact-${id}`,
    artifactHash: 'fixture-hash',
    snapshotID: `snapshot-${id}`,
    contentCreatedAt: '2026-09-08T00:00:00Z',
    validationStatus: 'valid',
    status: 'published',
    ruleCount: 1,
    partialCoverage: false,
    partialCoverageCount: 0,
    rendererID: 'fixture',
    rendererVersion: '1',
    contentType: 'text/plain',
    degradedSources: [],
    stale: false,
  })
  published.publish(build(OUTPUT_A))
  published.publish(build(OUTPUT_B))
  const scope = effectScope()
  const view = scope.run(() => useProfileView(() => PROFILE_ID))!
  view.selectOutput(OUTPUT_A)
  view.reveal()
  expect(view.revealed.value).toBe(true)
  view.selectOutput(OUTPUT_B)
  expect(view.revealed.value).toBe(false)
  view.reveal()
  expect(view.revealed.value).toBe(true)
  published.publish(build(OUTPUT_B, 'replaced'))
  expect(view.revealed.value).toBe(false)
  scope.stop()
  published.clear()
})
