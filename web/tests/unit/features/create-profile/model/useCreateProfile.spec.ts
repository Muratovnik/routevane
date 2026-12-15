import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'

import { forgetForecastObservations } from '@/entities/profile-composition/model/forecast'
import { useCreateProfile } from '@/features/create-profile/model/useCreateProfile'
import { invalidateCatalogCache } from '@/shared/api/catalog'
import { useLocale } from '@/shared/i18n/useLocale'

const PROFILE_ID = 'a'.repeat(32)

const json = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const stubService = (lists = [{ id: 'discord', title: 'Discord' }]) => {
  const fetchMock = vi.fn((input: unknown, init?: RequestInit) => {
    const path = String(input)
    if (path === '/v1/lists')
      return Promise.resolve(
        json({
          lists: lists.map((list) => list.id),
          list_details: lists.map((list) => ({ ...list, categories: [] })),
          categories: [],
        }),
      )
    if (path === '/v1/targets')
      return Promise.resolve(
        json({
          targets: [
            {
              id: 'keenetic',
              title: 'Keenetic',
              kind: 'router',
              format_key: 'keenetic-v1',
              renderer_id: 'keenetic-route-bat',
              file_extension: 'bat',
              manual_installation_hint: 'Install it by hand.',
              manual_installation_steps: ['Install it by hand.'],
            },
          ],
        }),
      )
    if (path === '/v1/deployments/targets')
      return Promise.resolve(json({ targets: [] }))
    // An unanswered forecast leaves creating available.
    if (path === '/v1/profiles/preview')
      return Promise.resolve(json({ error: 'nothing observed' }, 404))
    if (path === '/v1/profiles' && init?.method === 'POST')
      return Promise.resolve(
        json({
          profile: {
            id: PROFILE_ID,
            name: 'Discord',
            lists: ['discord'],
            categories: [],
            exclusions: [],
            created_at: '2026-09-12T12:00:00Z',
            updated_at: '2026-09-12T12:00:00Z',
          },
        }),
      )
    return Promise.reject(new Error(`unexpected request ${path}`))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const creations = (fetchMock: ReturnType<typeof stubService>): number =>
  fetchMock.mock.calls.filter(
    ([input, init]) =>
      String(input) === '/v1/profiles' &&
      (init as RequestInit | undefined)?.method === 'POST',
  ).length

describe('useCreateProfile', () => {
  beforeEach(() => {
    invalidateCatalogCache()
    forgetForecastObservations()
    useLocale().setLocale('en')
  })

  afterEach(() => vi.unstubAllGlobals())

  it('rereads a collection that grew during creation without resubmitting its draft', async () => {
    const request = stubService()
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile('discord'))!
    try {
      await setup.initialize()
      setup.setName('Family')
      setup.setTarget('keenetic')
      request.mockResolvedValueOnce(
        json(
          {
            error: 'operation failed',
            code: 'profile_priority_limit',
            projected_lists: 132,
            maximum_lists: 128,
          },
          422,
        ),
      )
      request.mockRejectedValueOnce(new Error('Unavailable catalog'))
      expect(await setup.create()).toBeNull()
      expect(
        request.mock.calls.filter(([url]) => url === '/v1/lists'),
      ).toHaveLength(2)
      expect(setup.listLimit.value).toEqual({ projected: 132, maximum: 128 })
      expect(await setup.create()).toBeNull()
      expect(creations(request)).toBe(1)
      expect(setup.name.value).toBe('Family')
      expect(setup.selectedTargetID.value).toBe('keenetic')
      expect(setup.resolvedListIDs.value).toEqual(['discord'])
    } finally {
      scope.stop()
    }
  })

  it('counts unique members after live categories and exclusions before allowing a write', async () => {
    const library = Array.from({ length: 129 }, (_, index) => ({
      id: `list-${index}`,
      title: `List ${index}`,
    }))
    const request = stubService(library)
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile())!
    try {
      await setup.initialize()
      setup.registerCatalog({
        categories: [
          {
            id: 'one',
            title: 'One',
            custom: true,
            lists: library.slice(0, 128).map(({ id }) => id),
          },
          {
            id: 'two',
            title: 'Two',
            custom: true,
            lists: ['list-127', 'list-128'],
          },
        ],
        listDetails: library.map((list) => ({ ...list, categories: [] })),
        targets: setup.targets.value,
        lists: library.map(({ id }) => id),
      })
      setup.composition.value = {
        ...setup.composition.value,
        categories: ['one', 'two'],
      }
      setup.setName('Family')
      setup.setTarget('keenetic')
      expect(setup.resolvedListIDs.value).toHaveLength(129)
      expect(await setup.create()).toBeNull()
      expect(creations(request)).toBe(0)
      setup.removeList('list-127')
      expect(setup.resolvedListIDs.value).toHaveLength(128)
      expect(await setup.create()).toMatchObject({ profileID: PROFILE_ID })
      expect(creations(request)).toBe(1)
    } finally {
      scope.stop()
    }
  })

  it.each([
    ['lost connection', () => Promise.reject(new TypeError('Network failure'))],
    [
      'empty desktop reply',
      () => Promise.resolve(new Response(null, { status: 503 })),
    ],
    [
      'invalid refusal',
      () => Promise.resolve(json({ gateway: 'unknown' }, 503)),
    ],
    ['broken success', () => Promise.resolve(json({ profile: {} }, 201))],
  ] as const)(
    'holds the draft and prevents another POST after %s',
    async (_label, reply) => {
      const request = stubService()
      const scope = effectScope()
      const setup = scope.run(() => useCreateProfile('discord'))!
      try {
        await setup.initialize()
        setup.setName('My profile')
        setup.setTarget('keenetic')
        request.mockImplementationOnce(reply)
        expect(await setup.create()).toBeNull()
        expect(setup.flowState.value).toBe('unconfirmed')
        expect(setup.dirty.value).toBe(true)
        expect(setup.startable.value).toBe(false)
        expect(await setup.create()).toBeNull()
        expect(creations(request)).toBe(1)
        expect(setup.name.value).toBe('My profile')
        expect(setup.resolvedListIDs.value).toEqual(['discord'])
        expect(setup.selectedTargetID.value).toBe('keenetic')
      } finally {
        scope.stop()
      }
    },
  )

  it('lets the operator retry a definite refusal but holds a completed request', async () => {
    const request = stubService()
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile('discord'))!
    try {
      await setup.initialize()
      setup.setTarget('keenetic')
      request.mockResolvedValueOnce(json({ error: 'unavailable' }, 503))
      expect(await setup.create()).toBeNull()
      expect(setup.flowState.value).toBe('failed')
      expect(setup.startable.value).toBe(true)
      expect(await setup.create()).toEqual({
        profileID: PROFILE_ID,
        targetID: 'keenetic',
      })
      expect(setup.dirty.value).toBe(false)
      expect(await setup.create()).toBeNull()
      expect(creations(request)).toBe(2)
    } finally {
      scope.stop()
    }
  })

  it('protects the first selection even before a format is chosen', async () => {
    stubService()
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile())!
    await setup.initialize()
    expect(setup.dirty.value).toBe(false)
    setup.composition.value = { ...setup.composition.value, lists: ['discord'] }
    await nextTick()
    expect(setup.dirty.value).toBe(true)
    setup.removeList('discord')
    await nextTick()
    expect(setup.dirty.value).toBe(false)
    setup.setTarget('keenetic')
    expect(setup.dirty.value).toBe(true)
    scope.stop()
  })

  it('updates the suggested name and retires a deleted handoff without dirtying the draft', async () => {
    const library = [{ id: 'discord', title: 'Discord' }]
    stubService(library)
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile('discord'))!
    try {
      await setup.initialize()
      library[0]!.title = 'Calls'
      await setup.catalogRefresh.retry()
      await nextTick()
      expect(setup.name.value).toBe('Calls')
      expect(setup.dirty.value).toBe(false)

      library.pop()
      await setup.catalogRefresh.retry()
      await nextTick()
      expect(setup.catalogState.value).toBe('empty')
      expect(setup.resolvedListIDs.value).toEqual([])
      expect(setup.forecastPending.value).toBe(false)
      expect(setup.name.value).toBe('')
      expect(setup.dirty.value).toBe(false)

      library.push({ id: 'discord', title: 'New list' })
      await setup.catalogRefresh.retry()
      expect(setup.catalogState.value).toBe('ready')
      expect(setup.resolvedListIDs.value).toEqual([])
    } finally {
      scope.stop()
    }
  })

  it('can pick a newly added list after an initially empty catalog', async () => {
    const library: { id: string; title: string }[] = []
    stubService(library)
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile())!
    try {
      await setup.initialize()
      expect(setup.catalogState.value).toBe('empty')
      library.push({ id: 'discord', title: 'Calls' })
      await setup.catalogRefresh.retry()
      expect(setup.catalogState.value).toBe('ready')
      expect(setup.defaultPriority.value).toEqual(['discord'])
      expect(setup.startable.value).toBe(true)
    } finally {
      scope.stop()
    }
  })

  it('applies the list handoff once when a focus read recovers a failed first load', async () => {
    const request = stubService()
    request.mockResolvedValueOnce(json({ error: 'unavailable' }, 503))
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile('discord'))!
    try {
      await setup.initialize()
      expect(setup.catalogState.value).toBe('failed')
      await setup.catalogRefresh.retry()
      expect(setup.catalogState.value).toBe('ready')
      expect(setup.resolvedListIDs.value).toEqual(['discord'])
      setup.removeList('discord')
      await setup.catalogRefresh.retry()
      expect(setup.resolvedListIDs.value).toEqual([])
      expect(setup.dirty.value).toBe(true)
    } finally {
      scope.stop()
    }
  })

  it('keeps edits and follows live categories without posting retired references', async () => {
    const request = stubService()
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile())!
    try {
      await setup.initialize()
      const readLibrary = (ids: string[], live: string[]) =>
        setup.registerCatalog({
          lists: ids,
          listDetails: ids.map((id) => ({ id, title: id, categories: [] })),
          categories: [
            { id: 'live', title: 'Live', lists: live, custom: true },
            ...(ids.includes('retired')
              ? [{ id: 'old', title: 'Old', lists: ['retired'], custom: true }]
              : []),
          ],
          targets: setup.targets.value,
        })
      readLibrary(['a', 'b', 'c', 'd', 'removed', 'retired'], ['b', 'c', 'd'])
      setup.composition.value = {
        lists: ['a', 'removed'],
        categories: ['live', 'old'],
        exclusions: ['c', 'retired'],
        listDomains: { a: ['a.example'], removed: ['obsolete.example'] },
      }
      setup.setPriority(['b', 'a', 'd', 'removed'])
      setup.setName('My draft')
      setup.setTarget('keenetic')
      await nextTick()

      readLibrary(['new', 'a', 'b', 'c', 'd'], ['b', 'c', 'new'])
      await nextTick()
      expect(setup.resolvedListIDs.value).toEqual(['b', 'a', 'new'])
      expect(setup.canCreate.value).toBe(true)
      await expect(setup.create()).resolves.toMatchObject({
        targetID: 'keenetic',
      })
      const post = request.mock.calls.find(([url]) => url === '/v1/profiles')
      expect(JSON.parse(String(post?.[1]?.body))).toEqual({
        name: 'My draft',
        lists: ['a'],
        categories: ['live'],
        exclusions: ['c'],
        list_domains: { a: ['a.example'] },
        priority: ['b', 'a', 'new'],
      })
    } finally {
      scope.stop()
    }
  })

  it('submits a valid suggestion for a large selection without replacing a manual name', async () => {
    const first = 'Я'.repeat(59)
    const second = 'Б'.repeat(59)
    const request = stubService([
      { id: 'a', title: first },
      { id: 'b', title: second },
      { id: 'c', title: '🚲' },
    ])
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile())!
    await setup.initialize()
    setup.setTarget('keenetic')
    setup.composition.value = { ...setup.composition.value, lists: ['a', 'b'] }
    await nextTick()
    expect(setup.name.value).toBe(first + ', ' + second)
    setup.composition.value = {
      ...setup.composition.value,
      lists: ['a', 'b', 'c'],
    }
    await nextTick()
    await setup.create()
    const posts = request.mock.calls.filter(([url]) => url === '/v1/profiles')
    expect(posts).toHaveLength(1)
    const body = JSON.parse(String(posts[0]![1]?.body))
    expect(body.lists).toEqual(['a', 'b', 'c'])
    expect(body.name).toContain(first)
    expect([...body.name].length).toBeLessThanOrEqual(120)
    scope.stop()
  })

  // Creating hands the new profile to the caller, which navigates to it. Until
  // the screen is gone, a second activation must not store a second profile.
  it('stays busy after a profile is created so a repeated create stores nothing', async () => {
    const fetchMock = stubService()
    const scope = effectScope()
    const setup = scope.run(() => useCreateProfile())!
    await setup.initialize()
    setup.composition.value = {
      lists: ['discord'],
      categories: [],
      exclusions: [],
      listDomains: {},
      priority: ['discord'],
    }
    setup.setTarget('keenetic')
    setup.setName('My own name')
    await nextTick()
    expect(setup.name.value).toBe('My own name')
    expect(setup.canCreate.value).toBe(true)

    await expect(setup.create()).resolves.toEqual({
      profileID: PROFILE_ID,
      targetID: 'keenetic',
    })
    expect(setup.busy.value).toBe(true)
    expect(setup.canCreate.value).toBe(false)

    await expect(setup.create()).resolves.toBeNull()
    expect(creations(fetchMock)).toBe(1)
    scope.stop()
  })
})
