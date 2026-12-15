import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h, nextTick, reactive } from 'vue'

import {
  useListDetail,
  type ListDetailProps,
} from '@/entities/profile-composition/model/useListDetail'
import { invalidateCatalogCache } from '@/shared/api/catalog'
import { useLocale } from '@/shared/i18n/useLocale'

const BYTE_LIMIT = 1024 * 1024
const json = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const contents = (listID = 'discord', observed = true) => ({
  list_id: listID,
  rows: [],
  sources: observed
    ? []
    : [{ id: 'feed', type: 'http', custom: false, enabled: true }],
  observed,
})

const mount = async (initial?: ListDetailProps) => {
  const props = reactive<ListDetailProps>(
    initial ?? {
      mode: 'library',
      list: { id: 'discord', title: 'Discord', categories: [] },
    },
  )
  const report = {
    close: vi.fn(),
    updated: vi.fn(),
    remove: vi.fn(),
  }
  let model: ReturnType<typeof useListDetail> | undefined
  const screen = await render(
    defineComponent({
      setup: () => {
        model = useListDetail(props, report)
        return () => h('div')
      },
    }),
  )
  return { model: model!, props, report, unmount: screen.unmount }
}

// A response body is read on the browser's task queue. Let it settle before a
// negative assertion about a follow-up request; no wall-clock delay is needed.
const browserTurn = (): Promise<void> =>
  new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.addEventListener(
      'message',
      () => {
        channel.port1.close()
        channel.port2.close()
        resolve()
      },
      { once: true },
    )
    channel.port1.start()
    channel.port2.postMessage(null)
  })

beforeEach(() => {
  useLocale().setLocale('en')
  invalidateCatalogCache()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const selectionLimit = (
  resource: 'list_verdicts' | 'verdicts',
  maximum: number,
) =>
  json(
    {
      error: 'operation failed',
      code: 'library_capacity_limit',
      resource,
      projected: maximum + 1,
      maximum,
    },
    422,
  )

it('preserves a typed entry when the list cannot hold another manual change', async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json(contents()))
    .mockResolvedValueOnce(selectionLimit('list_verdicts', 2048))
  vi.stubGlobal('fetch', fetchMock)
  const { model } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  model.onAddValuesOpen(true)
  model.addValuesDraft.value = 'manual.example'
  await model.onAddValues()
  expect(model.addError.value).toContain(
    '2,049 manual entry changes in this list, limit 2,048.',
  )
  expect(model.addValuesDraft.value).toBe('manual.example')
  expect(model.addValuesOpen.value).toBe(true)
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('shows the library limit after a saved batch and retries only the original remainder', async () => {
  const entries = Array.from(
    { length: 1025 },
    (_, i) => 'group-' + i + '.example',
  )
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json(contents()))
    .mockResolvedValueOnce(json(contents()))
    .mockResolvedValueOnce(selectionLimit('verdicts', 16384))
    .mockResolvedValueOnce(selectionLimit('verdicts', 16384))
    .mockResolvedValueOnce(json(contents()))
  vi.stubGlobal('fetch', fetchMock)
  const { model } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  model.onAddValuesOpen(true)
  model.addValuesDraft.value = 'typed.example'
  await model.onImportFile(new File([entries.join('\n')], 'import.txt'))
  expect(model.importStatus.value).toContain('Confirmed 1024 of 1025 entries.')
  expect(model.importStatus.value).toContain(
    '16,385 manual entry changes across the library, limit 16,384.',
  )
  expect(fetchMock).toHaveBeenCalledTimes(3)
  await model.onRetryImport()
  expect(model.importStatus.value).toContain('16,385')
  expect(model.addValuesDraft.value).toBe('typed.example')
  await model.onRetryImport()
  expect(model.importStatus.value).toBe('')
  expect(fetchMock).toHaveBeenCalledTimes(5)
  for (const call of fetchMock.mock.calls.slice(2))
    expect(JSON.parse(String(call[1]?.body))).toEqual({
      values: ['group-1024.example'],
      verdict: 'include',
    })
})

it.each([
  'saved entry',
  'refused entry',
  'empty file',
  'oversized file',
  'unreadable file',
])(
  'retains the original import remainder after a separate %s',
  async (action) => {
    const entries = Array.from(
      { length: 1025 },
      (_, i) => 'group-' + i + '.example',
    )
    const post = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(contents()))
      .mockResolvedValueOnce(json(contents()))
      .mockResolvedValueOnce(selectionLimit('list_verdicts', 2048))
      .mockImplementation(async () => json(contents()))
    if (action === 'refused entry')
      post.mockResolvedValueOnce(selectionLimit('list_verdicts', 2048))
    vi.stubGlobal('fetch', post)
    const { model } = await mount()
    await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
    model.onAddValuesOpen(true)
    model.addValuesDraft.value = 'typed.example'
    await model.onImportFile(new File([entries.join('\n')], 'first.txt'))
    const status = model.importStatus.value
    expect(status).toContain('Confirmed 1024 of 1025 entries.')
    if (action === 'saved entry' || action === 'refused entry') {
      await model.onAddValues()
    } else {
      const file = new File(
        [action === 'oversized file' ? 'x'.repeat(BYTE_LIMIT + 1) : ''],
        'next.txt',
      )
      if (action === 'unreadable file')
        vi.spyOn(file, 'text').mockRejectedValue(new Error('read failed'))
      await model.onImportFile(file)
    }
    const saved = action === 'saved entry'
    expect(model.addError.value !== '').toBe(!saved)
    expect(model.addValuesDraft.value).toBe(saved ? '' : 'typed.example')
    expect(model.importStatus.value).toBe(status)
    model.onAddValuesOpen(false)
    model.onAddValuesOpen(true)
    await model.onRetryImport()
    expect(JSON.parse(String(post.mock.calls.at(-1)?.[1]?.body))).toEqual({
      values: ['group-1024.example'],
      verdict: 'include',
    })
    expect(model.importStatus.value).toBe('')
  },
)

it('a valid replacement file retires the previous pending import', async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json(contents()))
    .mockResolvedValueOnce(selectionLimit('list_verdicts', 2048))
    .mockResolvedValueOnce(json(contents()))
  vi.stubGlobal('fetch', fetchMock)
  const { model } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  model.onAddValuesOpen(true)
  await model.onImportFile(new File(['first.example'], 'first.txt'))
  expect(model.pendingImport.value).not.toBeNull()
  await model.onImportFile(new File(['next.example'], 'next.txt'))
  expect(model.importStatus.value).toBe('')
  expect(model.pendingImport.value).toBeNull()
  await model.onRetryImport()
  expect(fetchMock).toHaveBeenCalledTimes(3)
  expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toEqual({
    values: ['next.example'],
    verdict: 'include',
  })
})

it('rejects an oversized file before reading it and preserves the typed draft', async () => {
  const fetchMock = vi.fn(async () => json(contents()))
  vi.stubGlobal('fetch', fetchMock)
  const { model } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  model.addValuesDraft.value = 'typed.example.test'
  model.onAddValuesOpen(true)
  const file = new File(['x'.repeat(BYTE_LIMIT + 1)], 'large.txt')
  const read = vi.spyOn(file, 'text')

  await model.onImportFile(file)

  expect(read).not.toHaveBeenCalled()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(model.addError.value).toBe(useLocale().t('listCard.import.tooLarge'))
  expect(model.addValuesDraft.value).toBe('typed.example.test')
  expect(model.addValuesOpen.value).toBe(true)
  expect(model.saving.value).toBe(false)
})

it('accepts exactly 1 MiB and sends parsed entries through the normal endpoint', async () => {
  const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) =>
    json(contents()),
  )
  vi.stubGlobal('fetch', fetchMock)
  const { model } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  const prefix = 'example.test\n#'
  const file = new File(
    [prefix, 'x'.repeat(BYTE_LIMIT - prefix.length)],
    'exact.txt',
  )
  const read = vi.spyOn(file, 'text')

  await model.onImportFile(file)

  expect(file.size).toBe(BYTE_LIMIT)
  expect(read).toHaveBeenCalledOnce()
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(fetchMock.mock.calls[1]?.[0]).toBe('/v1/lists/discord/domains')
  expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
    values: ['example.test'],
    verdict: 'include',
  })
  expect(model.addError.value).toBe('')
  expect(model.saving.value).toBe(false)
})

it('keeps the confirmed batch and retries only the unconfirmed entries', async () => {
  const entries = Array.from(
    { length: 1025 },
    (_, index) => `entry-${index}.test`,
  )
  const snapshot = (size: number) =>
    json({
      ...contents(),
      rows: entries.slice(0, size).map((value) => ({
        value,
        enabled: true,
        kind: 'domain',
        origin: 'manual',
      })),
    })
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json(contents()))
    .mockResolvedValueOnce(snapshot(1024))
    .mockResolvedValueOnce(json({}, 503))
    .mockResolvedValueOnce(snapshot(1025))
  vi.stubGlobal('fetch', fetchMock)
  const { model } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  model.onAddValuesOpen(true)
  model.addValuesDraft.value = 'typed.example.test'
  await model.onImportFile(new File([entries.join('\n')], 'routes.txt'))

  expect(model.enabledCount.value).toBe(1024)
  expect(model.addValuesOpen.value).toBe(true)
  expect(model.addValuesDraft.value).toBe('typed.example.test')
  expect(model.importStatus.value).toBe(
    'Confirmed 1024 of 1025 entries. Retry the remaining 1.',
  )
  await model.onRetryImport()

  expect(fetchMock).toHaveBeenCalledTimes(4)
  expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toEqual({
    values: ['entry-1024.test'],
    verdict: 'include',
  })
  expect(model.enabledCount.value).toBe(1025)
  expect(model.addValuesOpen.value).toBe(false)
  expect(model.importStatus.value).toBe('')
})

it('retries only the contents read after adding a source', async () => {
  const url = 'https://example.test/entries.txt'
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json(contents()))
    .mockResolvedValueOnce(json({}))
    .mockResolvedValueOnce(json({}, 503))
    .mockResolvedValueOnce(
      json({
        ...contents(),
        sources: [
          { id: 'feed-1', type: 'http', url, enabled: true, custom: true },
        ],
      }),
    )
  vi.stubGlobal('fetch', fetchMock)
  const { model } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  model.onSourcesOpenChange(true)
  model.feedOpen.value = true
  model.feedURL.value = url
  await model.onAddFeed()

  expect(model.feedOpen.value).toBe(false)
  expect(model.feedURL.value).toBe('')
  expect(model.feedError.value).toBe('')
  expect(model.sourceReadFailed.value).toBe(true)
  expect(model.sourceSummary.value).toBeNull()
  await model.onRetrySourceRead()
  expect(model.sourceReadFailed.value).toBe(false)
  expect(model.sourceCount.value).toBe(1)
  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
    '/v1/lists/discord/contents',
    '/v1/lists/discord/sources',
    '/v1/lists/discord/contents',
    '/v1/lists/discord/contents',
  ])
})

it('keeps the feed address for correction if the write itself fails', async () => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(json(contents()))
    .mockResolvedValueOnce(json({}, 422))
  vi.stubGlobal('fetch', fetchMock)
  const { model } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  model.feedOpen.value = true
  model.feedURL.value = 'https://example.test/entries.txt'
  await model.onAddFeed()

  expect(model.feedOpen.value).toBe(true)
  expect(model.feedURL.value).toBe('https://example.test/entries.txt')
  expect(model.feedError.value).toBe(useLocale().t('listCard.feed.failed'))
  expect(model.sourceReadFailed.value).toBe(false)
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('keeps the draft and panel after a file read failure so another file can be chosen', async () => {
  const fetchMock = vi.fn(async () => json(contents()))
  vi.stubGlobal('fetch', fetchMock)
  const { model } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  model.addValuesDraft.value = 'typed.example.test'
  model.onAddValuesOpen(true)
  const file = new File(['example.test'], 'unreadable.txt')
  vi.spyOn(file, 'text').mockRejectedValue(new Error('read failed'))

  await model.onImportFile(file)

  expect(model.addError.value).toBe(useLocale().t('listCard.action.failed'))
  expect(model.addValuesDraft.value).toBe('typed.example.test')
  expect(model.addValuesOpen.value).toBe(true)
  expect(model.saving.value).toBe(false)
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('does not start source work after the card unmounts with an unread contents request', async () => {
  const held = Promise.withResolvers<Response>()
  const fetchMock = vi.fn(() => held.promise)
  vi.stubGlobal('fetch', fetchMock)
  const { unmount } = await mount()
  expect(fetchMock).toHaveBeenCalledOnce()

  await unmount()
  held.resolve(json(contents('discord', false)))
  await browserTurn()
  await browserTurn()

  expect(fetchMock).toHaveBeenCalledOnce()
})

it('does not send a file that finishes reading after its card unmounts', async () => {
  const fetchMock = vi.fn(async () => json(contents()))
  vi.stubGlobal('fetch', fetchMock)
  const { model, unmount } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  const held = Promise.withResolvers<string>()
  const file = new File(['example.test'], 'held.txt')
  vi.spyOn(file, 'text').mockReturnValue(held.promise)
  const pending = model.onImportFile(file)
  await unmount()
  held.resolve('example.test')
  await pending
  expect(fetchMock).toHaveBeenCalledOnce()
})

it('stops issuing import batches when the card unmounts during a write', async () => {
  const held = Promise.withResolvers<Response>()
  const fetchMock = vi.fn((input: unknown) =>
    String(input).endsWith('/domains')
      ? held.promise
      : Promise.resolve(json(contents())),
  )
  vi.stubGlobal('fetch', fetchMock)
  const { model, unmount } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  const file = new File(
    [
      Array.from({ length: 1025 }, (_, index) => `entry-${index}.test`).join(
        '\n',
      ),
    ],
    'batch.txt',
  )
  const pending = model.onImportFile(file)
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  await unmount()
  held.resolve(json(contents()))
  await pending
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('does not clear a new card draft when the previous card write completes', async () => {
  const held = Promise.withResolvers<Response>()
  const fetchMock = vi.fn((input: unknown) => {
    const path = String(input)
    if (path.endsWith('/domains')) return held.promise
    return Promise.resolve(
      json(contents(path.includes('youtube') ? 'youtube' : 'discord')),
    )
  })
  vi.stubGlobal('fetch', fetchMock)
  const { model, props } = await mount()
  await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
  model.addValuesDraft.value = 'old.example.test'
  const pending = model.onAddValues()
  props.list = { id: 'youtube', title: 'YouTube', categories: [] }
  await nextTick()
  await vi.waitFor(() => expect(model.contents.value?.listID).toBe('youtube'))
  model.addValuesDraft.value = 'new.example.test'
  model.onAddValuesOpen(true)
  held.resolve(json(contents()))
  await pending
  expect(model.contents.value?.listID).toBe('youtube')
  expect(model.addValuesDraft.value).toBe('new.example.test')
  expect(model.addValuesOpen.value).toBe(true)
})

// A write that did not land says what happened: the service answered with an
// error, or nothing answered and the service is the thing to check.
const NO_ANSWER =
  'The change could not be saved. The local service did not answer. Check that Routevane is running.'
const ERROR_ANSWER =
  'The change could not be saved. The service received the request but answered with an error. Try again.'

const failedWrite = {
  'an error answer': () => Promise.resolve(json({ error: 'refused' }, 500)),
  'a lost request': () => Promise.reject(new TypeError('Failed to fetch')),
} as const

it.each([
  ['an error answer', ERROR_ANSWER],
  ['a lost request', NO_ANSWER],
] as const)(
  'words a failed rename by what happened: %s',
  async (kind, words) => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: unknown, init?: RequestInit) =>
        init?.method === 'POST'
          ? failedWrite[kind]()
          : Promise.resolve(json(contents())),
      ),
    )
    const { model, report } = await mount({
      mode: 'library',
      list: { id: 'mine', title: 'Mine', categories: [], custom: true },
    })
    await vi.waitFor(() => expect(model.contentsState.value).toBe('ready'))
    model.titleDraft.value = 'Renamed'

    await model.onRenameCustom()

    expect(model.titleError.value).toBe(words)
    expect(report.updated).not.toHaveBeenCalled()
  },
)
