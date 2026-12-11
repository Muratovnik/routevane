import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useProfiles } from '@/features/profiles/model/useProfiles'
import { invalidateCatalogCache } from '@/shared/api/catalog'
import { useLocale } from '@/shared/i18n/useLocale'
import {
  fakeOutput,
  fakeProfile,
  installShelfService,
} from '../support/shelfService'

const cursor = 'b'.repeat(32)
const firstID = 'a'.repeat(32)
const secondID = 'c'.repeat(32)

const json = (payload: unknown): Response =>
  new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json' },
  })

const profile = (
  id: string,
  name: string,
  archivedAt = '',
): Record<string, unknown> => ({
  id,
  name,
  lists: ['example'],
  categories: [],
  exclusions: [],
  resolved: ['example'],
  missing_categories: [],
  archived_at: archivedAt,
  created_at: '2026-09-12T12:00:00Z',
  updated_at: '2026-09-12T12:00:00Z',
  outputs: [],
})

describe('useProfiles pagination', () => {
  beforeEach(() => {
    invalidateCatalogCache()
    useLocale().setLocale('en')
  })

  afterEach(() => vi.unstubAllGlobals())

  it('refuses a shelf switch and archive while the profile refresh has not answered', async () => {
    const refresh = Promise.withResolvers<undefined>()
    const service = installShelfService({
      profiles: [
        fakeProfile(firstID, 'Newest', [fakeOutput('one', 'Keenetic')]),
      ],
      archivedElsewhere: 1,
      holdRefresh: refresh.promise,
    })
    const library = useProfiles()
    await library.initialize()
    const card = library.rows.value[0]!
    const rebuilding = library.rebuild(card)
    try {
      await library.selectShelf('archived')
      expect(library.shelf.value).toBe('active')
      expect(await library.setArchived(card, true)).toBe(false)
      expect(service.posts()).toEqual([`/v1/profiles/${firstID}/refresh`])
    } finally {
      refresh.resolve(undefined)
      await rebuilding
    }
    expect(library.rebuiltID.value).toBe(firstID)
    expect(await library.setArchived(card, true)).toBe(true)
    expect(service.posts()).toEqual([
      `/v1/profiles/${firstID}/refresh`,
      '/v1/outputs/one/build',
      `/v1/profiles/${firstID}/archive`,
    ])
  })

  it.each([200, 404])(
    'holds deletion through the return from the last archived row (%i)',
    async (status) => {
      const active = Promise.withResolvers<Response>()
      const request = vi
        .fn()
        .mockResolvedValueOnce(
          json({
            profiles: [profile(firstID, 'Archived', '2026-09-12T13:00:00Z')],
            next: '',
            archived_count: 1,
          }),
        )
        .mockResolvedValueOnce(
          status === 404
            ? new Response(null, { status })
            : json({ id: firstID, deleted_at: '2026-09-15T12:00:00Z' }),
        )
        .mockReturnValueOnce(active.promise)
      vi.stubGlobal('fetch', request)
      const library = useProfiles()
      await library.selectShelf('archived')
      const row = library.rows.value[0]!
      const deleting = library.removeForever(row)
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3))
      try {
        expect(library.deleting.value).toBe(firstID)
        expect(await library.removeForever(row)).toBe(false)
        expect(request).toHaveBeenCalledTimes(3)
      } finally {
        active.resolve(
          json({
            profiles: [profile(secondID, 'Active')],
            next: '',
            archived_count: 0,
          }),
        )
      }
      expect(await deleting).toBe(status === 200)
      expect(library.deleting.value).toBe('')
      expect(library.rows.value.map((card) => card.id)).toEqual([secondID])
      expect(library.state.value).toBe('ready')
    },
  )

  it('keeps retry available if leaving the last restored archive row fails to load the active shelf', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          profiles: [profile(firstID, 'Restored', '2026-09-12T13:00:00Z')],
          next: '',
          archived_count: 1,
        }),
      )
      .mockResolvedValueOnce(json({ profile: profile(firstID, 'Restored') }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        json({
          profiles: [profile(firstID, 'Restored')],
          next: '',
          archived_count: 0,
        }),
      )
    vi.stubGlobal('fetch', request)
    const library = useProfiles()
    await library.selectShelf('archived')
    expect(library.rows.value).toHaveLength(1)
    expect(await library.setArchived(library.rows.value[0]!, false)).toBe(true)
    expect(library.state.value).toBe('failed')
    await library.selectShelf('active')
    expect(library.rows.value.map((card) => card.id)).toEqual([firstID])
    expect(library.state.value).toBe('ready')
  })

  it('keeps late export formats when switching shelves during initial load', async () => {
    const formats = Promise.withResolvers<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        if (path === '/v1/export-formats') return formats.promise
        if (path.startsWith('/v1/profile-shelf/'))
          return json({ profiles: [], next: '', archived_count: 1 })
        return json({
          targets: [],
          devices: [],
          lists: [],
          list_details: [],
          categories: [],
        })
      }),
    )
    const library = useProfiles()
    const pending = library.initialize()
    await vi.waitFor(() => expect(library.state.value).toBe('ready'))
    await library.selectShelf('archived')
    formats.resolve(
      json({
        formats: [
          {
            id: 'fixture',
            renderer_id: 'fixture-renderer',
            file_extension: 'txt',
            content_type: 'text/plain',
          },
        ],
      }),
    )
    await pending
    expect(library.shelf.value).toBe('archived')
    expect(library.exportFormats.value.map((format) => format.id)).toEqual([
      'fixture',
    ])
  })

  it('drops a delayed continuation after archiving a loaded profile', async () => {
    const continued = Promise.withResolvers<Response>()
    const archive = Promise.withResolvers<Response>()
    const pages = vi.fn(() => continued.promise)
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init?: RequestInit) => {
        if (input === '/v1/profile-shelf/active')
          return Promise.resolve(
            json({
              profiles: [profile(firstID, 'Newest')],
              next: cursor,
              archived_count: 0,
            }),
          )
        if (input === '/v1/lists')
          return Promise.resolve(
            json({ lists: [], list_details: [], categories: [] }),
          )
        if (input === '/v1/deployments/targets')
          return Promise.resolve(json({ targets: [] }))
        if (input === '/v1/export-formats')
          return Promise.resolve(json({ formats: [] }))
        if (input === `/v1/profile-shelf/active/${cursor}`) return pages()
        if (
          input === `/v1/profiles/${firstID}/archive` &&
          init?.method === 'POST'
        )
          return archive.promise
        return Promise.reject(new Error(`unexpected request ${input}`))
      }),
    )

    const library = useProfiles()
    await library.initialize()
    const continuation = library.loadMore()
    const saving = library.setArchived(library.rows.value[0]!, true)
    // A second continuation started during the write could arrive on
    // either side of the POST and overwrite or double-count its result.
    await expect(library.loadMore()).resolves.toBe(false)
    expect(pages).toHaveBeenCalledTimes(1)
    archive.resolve(
      json({ profile: profile(firstID, 'Newest', '2026-09-12T13:00:00Z') }),
    )
    await expect(saving).resolves.toBe(true)
    continued.resolve(
      json({ profiles: [profile(secondID, 'Older')], next: '' }),
    )
    await expect(continuation).resolves.toBe(false)

    expect(library.rows.value).toEqual([])
    // The archive is counted by the server and read from its own shelf, never
    // reconstructed from rows this tab happened to load.
    expect(library.archivedCount.value).toBe(1)
    expect(library.nextCursor.value).toBe(cursor)
  })
})
