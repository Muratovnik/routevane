import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render, type RenderResult } from 'vitest-browser-vue'

import { forgetForecastObservations } from '@/entities/profile-composition/model/forecast'
import { useLocale } from '@/shared/i18n/useLocale'

import ProfileEditor from '@/features/view-profile/ui/ProfileEditor.vue'

const SAVE = 'Save and rebuild'
const CANCEL = 'Discard changes'
const PROFILE_ID = 'e'.repeat(32)
const OVERFLOW = 'Limited fixture: ≈ 6 of 1 — will not fit'

// A row inside the composition has a priority handle that states its list and
// its position; a row outside it has one that says the list must be added
// first. The handles are therefore the composition, read by stated position
// because the rows are drawn in the order the operator arranged them.
const COMPOSED =
  /^Change priority of list (?<list>.+), position (?<position>\d+)$/

const CATEGORIES = [
  {
    custom: false,
    id: 'communication',
    lists: ['discord', 'telegram'],
    title: 'Общение',
  },
]

const LISTS = [
  { categories: ['communication'], id: 'discord', title: 'Discord' },
  { categories: ['communication'], id: 'telegram', title: 'Telegram' },
  { categories: [], id: 'youtube', title: 'YouTube' },
]

const OUTPUTS: {
  id: string
  targetID: string
  title: string
  keepAddresses?: boolean
  fqdnGroupPrefix?: string
}[] = [
  { id: 'output-1', targetID: 'keenetic', title: 'Keenetic' },
  { id: 'output-2', targetID: 'limited-fixture', title: 'Limited fixture' },
]

const FORECAST_PAYLOAD = {
  targets: [
    {
      target_id: 'keenetic',
      maximum_rules: 1024,
      projected_rules: 6,
      fits: true,
      per_list: [
        { list_id: 'discord', rules: 3 },
        { list_id: 'telegram', rules: 2 },
        { list_id: 'youtube', rules: 1 },
      ],
    },
    {
      target_id: 'limited-fixture',
      maximum_rules: 1,
      projected_rules: 6,
      fits: false,
      per_list: [],
    },
  ],
}

const json = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const stubPreview = (preview?: () => Promise<Response>) => {
  const fetchMock = vi.fn((input: unknown) => {
    if (String(input).endsWith('/refresh'))
      return Promise.resolve(json({ refresh: {} }))
    return (preview ?? (() => Promise.resolve(json(FORECAST_PAYLOAD))))()
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const renderEditor = (
  overrides: Partial<{
    outputs: typeof OUTPUTS
    busy: boolean
    categories: typeof CATEGORIES
    lists: typeof LISTS
    exclusions: string[]
    priority: string[]
    listDomains: Record<string, string[]>
    selected: string[]
    selectedCategories: string[]
  }> = {},
) =>
  render(ProfileEditor, {
    props: {
      busy: false,
      profileId: PROFILE_ID,
      categories: CATEGORIES,
      exclusions: [],
      name: 'Chat and video',
      outputs: OUTPUTS,
      selected: ['youtube'],
      selectedCategories: ['communication'],
      listDomains: {},
      lists: LISTS,
      ...overrides,
    },
  })

const composition = (screen: RenderResult<unknown>): string[] =>
  screen
    .getByRole('button', { name: COMPOSED })
    .elements()
    .map(
      (handle) =>
        COMPOSED.exec(handle.getAttribute('aria-label') ?? '')?.groups ?? {},
    )
    .map((groups) => ({
      list: groups.list ?? '',
      position: Number(groups.position ?? 0),
    }))
    .sort((first, second) => first.position - second.position)
    .map((row) => row.list)

const yieldToBrowser = (): Promise<void> =>
  new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.addEventListener('message', () => resolve(), { once: true })
    channel.port1.start()
    channel.port2.postMessage(null)
  })

const settle = async (): Promise<void> => {
  await yieldToBrowser()
  await vi.advanceTimersByTimeAsync(0)
  await yieldToBrowser()
  await vi.advanceTimersByTimeAsync(0)
}

describe('ProfileEditor', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    forgetForecastObservations()
    useLocale().setLocale('en')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps the full catalog and ordered composition visible together', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()

    expect(composition(screen)).toEqual(['Discord', 'Telegram', 'YouTube'])
    // Catalog and composition are one table rather than two panes.
    expect(screen.getByRole('table').all()).toHaveLength(1)
    expect(screen.getByRole('row').all()).toHaveLength(LISTS.length + 1)
    expect(screen.getByRole('button', { name: 'Add lists' }).all()).toEqual([])
  })

  // The rail states what the profile already publishes, one format per line.
  // It is a fact about the stored profile, so it is captioned as the formats
  // themselves and not with the create form's question about where a new
  // profile should go. What saving does travels with the control that
  // does it, rather than standing above it as a sentence of its own.
  it('names the formats it publishes and says the effect of Save once', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()

    await expect
      .element(screen.getByText('Formats', { exact: true }))
      .toBeVisible()
    // The caption names the list it captions, so a reader of the list hears it.
    await expect
      .element(screen.getByRole('list', { name: 'Formats' }))
      .toBeVisible()
    // The create form's question is not asked of a stored profile.
    await expect
      .element(screen.getByRole('combobox', { name: 'Format', exact: true }))
      .not.toBeInTheDocument()
    for (const output of OUTPUTS)
      await expect
        .element(screen.getByText(output.title, { exact: true }))
        .toBeVisible()

    // What saving does is in the name of the control that does it, so no note
    // beside it repeats that name in a sentence.
    await expect
      .element(screen.getByRole('button', { name: 'Save and rebuild' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'What happens when saving' }))
      .not.toBeInTheDocument()
    await expect
      .element(
        screen.getByText('Saving rebuilds every format of this profile.'),
      )
      .not.toBeInTheDocument()
  })

  // The act on the draft is the first item of the rail and as wide as the rail.
  // What the draft says about itself stands on a line above it, and only while
  // there is something to say: a clean draft leaves the rail as the button alone.
  it('stands Save alone and full width on a clean draft', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()

    const save = screen.getByRole('button', { name: SAVE }).element()
    const rail = save.closest('form')!.getBoundingClientRect()
    const button = save.getBoundingClientRect()
    expect(Math.abs(button.width - rail.width)).toBeLessThanOrEqual(1)
    expect(button.top - rail.top).toBeLessThanOrEqual(1)
    await expect
      .element(screen.getByText('Unsaved changes'))
      .not.toBeInTheDocument()
  })

  it('puts the unsaved-changes line and Discard above Save, still full width', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()

    await screen.getByLabelText('Name').fill('Unsaved name')

    const save = screen.getByRole('button', { name: SAVE }).element()
    const saveBox = save.getBoundingClientRect()
    const rail = save.closest('form')!.getBoundingClientRect()
    for (const above of [
      screen.getByText('Unsaved changes').element(),
      screen.getByRole('button', { name: CANCEL }).element(),
    ])
      expect(above.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        saveBox.top,
      )
    expect(Math.abs(saveBox.width - rail.width)).toBeLessThanOrEqual(1)
  })

  it('states a missing list above Save when saving is attempted without one', async () => {
    stubPreview()
    const screen = await renderEditor({
      selected: ['youtube'],
      selectedCategories: [],
    })
    await settle()

    await screen
      .getByRole('checkbox', { name: 'Remove YouTube from the profile' })
      .click()
    await screen.getByRole('button', { name: SAVE }).click()

    const problem = screen.getByText('Select at least one list').element()
    expect(problem.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      screen
        .getByRole('button', { name: SAVE })
        .element()
        .getBoundingClientRect().top,
    )
  })

  it('lets a profile whose live collection emptied keep its choices on rename', async () => {
    const preview = stubPreview()
    const stored = {
      lists: [],
      categories: ['communication'],
      exclusions: ['removed'],
      priority: ['telegram'],
      listDomains: { telegram: [] },
    }
    const screen = await renderEditor({
      categories: [{ ...CATEGORIES[0]!, lists: [] }],
      selected: [],
      exclusions: stored.exclusions,
      priority: stored.priority,
      listDomains: stored.listDomains,
    })
    await screen.getByLabelText('Name').fill('Still following')
    await screen.getByRole('button', { name: SAVE }).click()
    await vi.advanceTimersByTimeAsync(600)
    expect(preview).not.toHaveBeenCalled()
    expect(screen.emitted('save')).toEqual([['Still following', stored]])
  })

  it('restores dormant preferences after undo but replaces them on a real edit', async () => {
    const preview = stubPreview()
    const priority = ['telegram', 'youtube', 'discord']
    const listDomains = { telegram: ['custom.example'], discord: [] }
    const screen = await renderEditor({
      categories: [{ ...CATEGORIES[0]!, lists: ['discord'] }],
      priority,
      listDomains,
      exclusions: ['removed'],
    })
    await screen.getByLabelText('Name').fill('Renamed')
    const handle = screen.getByRole('button', {
      name: /^Change priority of list YouTube/,
    })
    const reorder = async (direction: 'Down' | 'Up') => {
      handle.element().focus()
      await userEvent.keyboard(`{Arrow${direction}}`)
      await vi.advanceTimersByTimeAsync(600)
      await settle()
      const last = preview.mock.lastCall as unknown[]
      return JSON.parse(String((last[1] as RequestInit).body))
    }
    const edited = {
      priority: ['discord', 'youtube'],
      list_domains: { discord: [] },
      exclusions: [],
    }
    expect(await reorder('Down')).toMatchObject(edited)
    expect(await reorder('Up')).toMatchObject({
      profile_id: PROFILE_ID,
      priority,
      list_domains: listDomains,
      exclusions: ['removed'],
    })
    await screen.getByRole('button', { name: SAVE }).click()
    expect(screen.emitted('save')?.at(-1)).toEqual([
      'Renamed',
      {
        lists: ['youtube'],
        categories: ['communication'],
        priority,
        listDomains,
        exclusions: ['removed'],
      },
    ])
    await reorder('Down')
    await screen.getByRole('button', { name: SAVE }).click()
    expect(screen.emitted('save')?.at(-1)?.[1]).toMatchObject({
      priority: edited.priority,
      listDomains: edited.list_domains,
      exclusions: [],
    })
  })

  it('lets an existing collection grow past 128 lists but checks the limit on edits', async () => {
    const preview = stubPreview()
    const lists = Array.from({ length: 129 }, (_, index) => ({
      id: `list-${100 + index}`,
      title: `List ${100 + index}`,
      categories: ['communication'],
    }))
    const categories = [{ ...CATEGORIES[0]!, lists: lists.map(({ id }) => id) }]
    const priority = [lists[0]!.id]
    const screen = await renderEditor({
      lists,
      categories,
      selected: [],
      priority,
    })
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(preview).toHaveBeenCalledTimes(1)
    await screen.getByLabelText('Name').fill('Keep following')
    const save = screen.getByRole('button', { name: SAVE })
    await save.click()
    expect(screen.emitted('save')?.at(-1)?.[1]).toMatchObject({ priority })
    screen
      .getByRole('button', { name: /^Change priority of list List 100,/ })
      .element()
      .focus()
    await userEvent.keyboard('{ArrowDown}')
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(preview).toHaveBeenCalledTimes(1)
    await expect.element(save).toBeDisabled()
    await expect
      .element(screen.getByText(/129 lists selected, limit 128/))
      .toBeVisible()
    screen.getByLabelText('Name').element().focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.emitted('save')).toHaveLength(1)
    await screen
      .getByRole('checkbox', { name: 'Remove List 100 from the profile' })
      .click()
    await expect.element(save).toBeEnabled()
    await expect
      .element(screen.getByText(/129 lists selected, limit 128/))
      .not.toBeInTheDocument()
    await save.click()
    expect(screen.emitted('save')?.at(-1)?.[1]).toMatchObject({
      exclusions: ['list-100'],
    })
  })

  it('focuses the way back to the catalog when a missing selection is filtered out', async () => {
    stubPreview()
    const screen = await renderEditor({
      selected: ['youtube'],
      selectedCategories: [],
    })
    await settle()
    await screen
      .getByRole('checkbox', { name: 'Remove YouTube from the profile' })
      .click()
    const search = screen.getByRole('searchbox', { name: 'Find a list' })
    await search.fill('not found')
    const save = screen.getByRole('button', { name: SAVE })
    await save.click()

    expect(document.activeElement).not.toBe(save.element())
    await expect
      .element(screen.getByRole('button', { name: 'Show all lists' }))
      .toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect.element(search).toHaveValue('')
    await expect
      .element(
        screen.getByRole('checkbox', { name: 'Add Discord to the profile' }),
      )
      .toHaveFocus()
    expect(screen.emitted('save')).toBeUndefined()
  })

  it('does not recalculate when output objects refresh without changing the formats', async () => {
    const fetchMock = stubPreview()
    const screen = await renderEditor()
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await screen.rerender({
      outputs: OUTPUTS.map((output) => ({ ...output })),
    })
    await vi.advanceTimersByTimeAsync(600)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await screen.rerender({ outputs: [OUTPUTS[1]!] })
    await vi.advanceTimersByTimeAsync(600)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('weighs each list in the first format the profile publishes', async () => {
    const fetchMock = stubPreview()
    await vi.advanceTimersByTimeAsync(600)
    const screen = await renderEditor()
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    expect(fetchMock).toHaveBeenCalledWith('/v1/profiles/preview', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Routevane-Request': '1',
      },
      body: JSON.stringify({
        lists: ['youtube'],
        categories: ['communication'],
        exclusions: [],
        list_domains: {},
        priority: [],
        targets: ['keenetic', 'limited-fixture'],
        profile_id: PROFILE_ID,
      }),
    })

    // Each row states its own weight where a reader hears it.
    await expect
      .element(screen.getByRole('cell', { name: '≈ 3 rules' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('cell', { name: '≈ 1 rule' }))
      .toBeVisible()

    // A format that would refuse the draft says so; saving stays available,
    // because a failed rebuild is already reported per connection.
    await expect.element(screen.getByText(OVERFLOW)).toBeVisible()
  })

  // A format that keeps addresses beside domains is weighed with them, and
  // switching the setting asks again (ADR 0057).
  it('weighs a format that keeps addresses with its addresses', async () => {
    const fetchMock = stubPreview()
    const keeping = [
      { ...OUTPUTS[0]!, keepAddresses: true },
      { ...OUTPUTS[1]!, keepAddresses: false },
    ]
    const screen = await renderEditor({ outputs: keeping })
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    const sent = (call: number) => {
      // The stub takes only the URL; the request init is still the second argument.
      const init = (
        fetchMock.mock.calls[call] as unknown[] | undefined
      )?.[1] as RequestInit | undefined
      return JSON.parse(String(init?.body))
    }
    expect(sent(0).keep_addresses_targets).toEqual(['keenetic'])

    await screen.rerender({
      outputs: keeping.map((output) => ({ ...output, keepAddresses: false })),
    })
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sent(1)).not.toHaveProperty('keep_addresses_targets')
  })

  it('forecasts the saved prefix on edits and refresh, warning in exact bytes without blocking save', async () => {
    const fetchMock = stubPreview(() =>
      Promise.resolve(
        json({
          targets: [
            {
              target_id: 'keenetic-dns',
              maximum_rules: 38400,
              projected_rules: 1024,
              fits: false,
              capacity_limit: {
                kind: 'bytes',
                projected: 262145,
                maximum: 262144,
              },
              per_list: [],
            },
          ],
        }),
      ),
    )
    const output = {
      id: 'output-dns',
      targetID: 'keenetic-dns',
      title: 'Keenetic DNS',
      fqdnGroupPrefix: 'home',
      keepAddresses: true,
    }
    const screen = await renderEditor({ outputs: [OUTPUTS[0]!, output] })
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    const previews = () =>
      fetchMock.mock.calls
        .filter(([url]) => url === '/v1/profiles/preview')
        .map((call) =>
          JSON.parse(String(((call as unknown[])[1] as RequestInit).body)),
        )
    expect(previews()[0]).toMatchObject({
      fqdn_group_prefix: 'home',
      keep_addresses_targets: ['keenetic-dns'],
    })
    const warning = screen.getByText(
      'The profile does not fit Keenetic DNS. File size 262,145 bytes, limit 262,144',
    )
    await expect.element(warning).toBeVisible()
    await screen.rerender({
      outputs: [OUTPUTS[0]!, { ...output, fqdnGroupPrefix: 'work' }],
    })
    await expect.element(warning).not.toBeInTheDocument()
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    await screen.getByRole('button', { name: 'Refresh lists' }).click()
    await settle()
    expect(previews().map((preview) => preview.fqdn_group_prefix)).toEqual([
      'home',
      'work',
      'work',
    ])
    await screen.getByLabelText('Name').fill('Edited name')
    await expect.element(warning).toBeVisible()
    await screen.getByRole('button', { name: SAVE }).click()
    expect(screen.emitted('save')?.[0]?.[0]).toBe('Edited name')
  })

  // With nothing bound there is no format to weigh against, so the rows carry
  // no numbers at all rather than zeros.
  it('asks for no forecast when the profile publishes nowhere', async () => {
    const fetchMock = stubPreview()
    const screen = await renderEditor({ outputs: [] })
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    expect(fetchMock).not.toHaveBeenCalled()
    await expect
      .element(screen.getByText('will not fit', { exact: false }))
      .not.toBeInTheDocument()
    expect(
      screen.getByRole('cell', { name: 'No forecast' }).all(),
    ).toHaveLength(3)
    await expect
      .element(screen.getByText('Add a format to check overlaps').first())
      .toBeVisible()
    await expect
      .element(screen.getByText('Overlaps unknown'))
      .not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' }).all()).toEqual([])
  })

  // The editor asks the same question the composer does, so it hands over the
  // same material: every resolved profile, not just how many there are.
  it('reads every unobserved list of the draft, then asks again', async () => {
    const fetchMock = stubPreview(() =>
      Promise.resolve(
        fetchMock.mock.calls.filter(
          (call) => !String(call[0]).endsWith('/refresh'),
        ).length === 1
          ? json({ error: 'coverage missing', code: 'partial_coverage' }, 422)
          : json(FORECAST_PAYLOAD),
      ),
    )
    const screen = await renderEditor()
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    expect(
      fetchMock.mock.calls
        .map((call) => String(call[0]))
        .filter((path) => path.endsWith('/refresh')),
    ).toEqual([
      '/v1/lists/discord/refresh',
      '/v1/lists/telegram/refresh',
      '/v1/lists/youtube/refresh',
    ])
    await expect.element(screen.getByText(OVERFLOW)).toBeVisible()
  })

  it('takes a list back out of the draft and saves what is left', async () => {
    stubPreview()
    const screen = await renderEditor({
      listDomains: { discord: ['custom.example'], youtube: ['video.example'] },
    })
    await settle()

    await screen
      .getByRole('checkbox', { name: 'Remove Discord from the profile' })
      .click()
    expect(composition(screen)).toEqual(['Telegram', 'YouTube'])

    await screen.getByRole('button', { name: SAVE }).click()
    expect(screen.emitted('save')?.at(-1)).toEqual([
      'Chat and video',
      {
        lists: ['youtube'],
        categories: ['communication'],
        // The category still carries Discord, so taking it out is recorded as
        // a standing exception rather than by freezing the members.
        exclusions: ['discord'],
        priority: ['telegram', 'youtube'],
        listDomains: { youtube: ['video.example'] },
      },
    ])

    // The saved exclusion ends the draft. Selecting the list in a new draft
    // must not restore domains the stored profile no longer carries.
    await screen.rerender({
      exclusions: ['discord'],
      priority: ['telegram', 'youtube'],
      listDomains: { youtube: ['video.example'] },
    })
    await screen
      .getByRole('checkbox', { name: 'Add Discord to the profile' })
      .click()
    await screen.getByRole('button', { name: SAVE }).click()
    expect(screen.emitted('save')?.at(-1)?.[1]).toEqual({
      lists: ['youtube'],
      categories: ['communication'],
      exclusions: [],
      priority: ['telegram', 'youtube', 'discord'],
      listDomains: { youtube: ['video.example'] },
    })
  })

  it.each([{ domains: ['custom.example'] }, { domains: [] }])(
    'restores a temporarily removed list with its explicit domains $domains',
    async ({ domains }) => {
      stubPreview()
      const screen = await renderEditor({ listDomains: { discord: domains } })
      await settle()
      await screen
        .getByRole('checkbox', { name: 'Remove Discord from the profile' })
        .click()
      await screen
        .getByRole('checkbox', { name: 'Add Discord to the profile' })
        .click()
      await expect
        .element(screen.getByRole('button', { name: SAVE }))
        .toBeDisabled()
      await screen.getByLabelText('Name').fill('Renamed')
      await screen.getByRole('button', { name: SAVE }).click()
      expect(screen.emitted('save')?.at(-1)?.[1]).toMatchObject({
        listDomains: { discord: domains },
      })
    },
  )

  it('returns to a clean draft when the same list is removed and restored', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()
    const stored = composition(screen)

    await screen
      .getByRole('checkbox', { name: 'Remove Discord from the profile' })
      .click()
    await screen
      .getByRole('checkbox', { name: 'Add Discord to the profile' })
      .click()

    expect(composition(screen)).toEqual(stored)
    await expect
      .element(screen.getByRole('button', { name: CANCEL }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: SAVE }))
      .toBeDisabled()
  })

  // Save is offered when the stored profile and the draft say different things.
  // The stored profile arrives in the server's order and the draft is kept in a
  // normalised one, so comparing them as written offered a save for a profile
  // nobody had edited.
  it('offers a save for a different profile, not for a differently written one', async () => {
    stubPreview()
    const screen = await renderEditor({
      exclusions: ['discord', 'telegram'],
      listDomains: { youtube: ['a.example', 'b.example'] },
    })
    await settle()
    await expect
      .element(screen.getByRole('button', { name: CANCEL }))
      .not.toBeInTheDocument()

    await screen.rerender({
      exclusions: ['telegram', 'discord'],
      listDomains: { youtube: ['b.example', 'a.example'] },
    })
    await expect
      .element(screen.getByRole('button', { name: CANCEL }))
      .not.toBeInTheDocument()

    // A stored profile that really changed under an untouched draft — read
    // again after a write elsewhere on the page — is followed, not offered
    // back to the operator as an edit they never made.
    await screen.rerender({ exclusions: ['discord'] })
    expect([...composition(screen)].sort()).toEqual(['Telegram', 'YouTube'])
    await expect
      .element(screen.getByRole('button', { name: CANCEL }))
      .not.toBeInTheDocument()
  })

  // The profile page re-reads the stored profile after every write on any of
  // its facets, and this editor stays mounted through that read. What the
  // operator has typed and not saved is theirs until they save or discard it.
  it('keeps an unsaved draft when the stored profile is read again', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()
    const name = screen.getByLabelText('Name')
    await name.fill('Unsaved name')
    await screen
      .getByRole('checkbox', { name: 'Remove Discord from the profile' })
      .click()
    const drafted = composition(screen)

    await screen.rerender({ busy: true })
    await screen.rerender({
      busy: false,
      exclusions: [],
      name: 'Chat and video',
      selected: ['youtube'],
      selectedCategories: ['communication'],
    })
    await screen.rerender({ name: 'Renamed in another tab' })

    await expect.element(name).toHaveValue('Unsaved name')
    expect(composition(screen)).toEqual(drafted)
    await expect
      .element(screen.getByRole('button', { name: CANCEL }))
      .toBeVisible()
  })

  it('takes the stored profile once the save it submitted has landed', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()
    const name = screen.getByLabelText('Name')
    await name.fill('  Saved name  ')
    await screen
      .getByRole('checkbox', { name: 'Remove Discord from the profile' })
      .click()
    await screen.getByRole('button', { name: SAVE }).click()
    const [savedName, saved] = screen.emitted('save')!.at(-1) as [
      string,
      {
        lists: string[]
        categories: string[]
        exclusions: string[]
        priority: string[]
      },
    ]

    await screen.rerender({ busy: true })
    await screen.rerender({
      busy: false,
      exclusions: saved.exclusions,
      name: savedName,
      priority: saved.priority,
      selected: saved.lists,
      selectedCategories: saved.categories,
    })

    await expect.element(name).toHaveValue('Saved name')
    await expect
      .element(screen.getByRole('button', { name: CANCEL }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: SAVE }))
      .toBeDisabled()
  })

  it('cancels the edited name and composition without saving', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()
    const stored = composition(screen)

    const name = screen.getByLabelText('Name')
    await name.fill('Unsaved name')
    await screen
      .getByRole('checkbox', { name: 'Remove Discord from the profile' })
      .click()
    expect(composition(screen)).not.toEqual(stored)

    await screen.getByRole('button', { name: CANCEL }).click()

    await expect.element(name).toHaveValue('Chat and video')
    expect(composition(screen)).toEqual(stored)
    expect(screen.emitted('save')).toBeUndefined()
    await expect
      .element(screen.getByRole('button', { name: CANCEL }))
      .not.toBeInTheDocument()
  })

  it('restores row positions as well as priority when discarding a reorder', async () => {
    stubPreview()
    const screen = await renderEditor({
      priority: ['telegram', 'discord', 'youtube'],
    })
    await settle()
    await screen.getByRole('button', { name: /^Communication/ }).click()
    const rows = () =>
      screen
        .getByRole('button', { name: COMPOSED })
        .elements()
        .map((button) => button.getAttribute('aria-label'))
    const saved = rows()
    expect(saved).toEqual([
      'Change priority of list Telegram, position 1',
      'Change priority of list Discord, position 2',
    ])
    screen.getByRole('button', { name: COMPOSED }).first().element().focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(rows()).toEqual([
      'Change priority of list Discord, position 1',
      'Change priority of list Telegram, position 2',
    ])
    await screen
      .getByRole('checkbox', { name: 'Remove Discord from the profile' })
      .click()
    await screen.getByRole('button', { name: CANCEL }).click()

    expect(rows()).toEqual(saved)
    expect(screen.emitted('save')).toBeUndefined()
  })

  it('stops following a category when its row is removed', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()

    // Filter down to the category, stop following it, then clear the filter.
    await screen.getByRole('button', { name: /^Communication/ }).click()
    await screen
      .getByRole('button', {
        name: /^New lists: (?:automatic|manual) · Follow “Communication”$/,
      })
      .click()
    await screen
      .getByRole('menuitem', {
        name: 'Clear this category and select lists manually',
      })
      .click()
    await screen.getByRole('button', { name: 'All categories' }).click()

    expect(composition(screen)).toEqual(['YouTube'])
    await screen.getByRole('button', { name: SAVE }).click()
    expect(screen.emitted('save')?.at(-1)?.[1]).toEqual({
      lists: ['youtube'],
      categories: [],
      exclusions: [],
      priority: ['youtube'],
      listDomains: {},
    })
  })

  it('keeps focus on the moved row across consecutive keyboard commands', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()

    const handle = screen.getByRole('button', {
      name: /^Change priority of list Telegram/,
    })
    handle.element().focus()
    await userEvent.keyboard('{ArrowUp}')
    expect(composition(screen)).toEqual(['Telegram', 'Discord', 'YouTube'])
    await expect.element(handle).toHaveFocus()
    await userEvent.keyboard('{End}')
    expect(composition(screen)).toEqual(['Discord', 'YouTube', 'Telegram'])
    await expect.element(handle).toHaveFocus()
    await userEvent.keyboard('{Home}')
    expect(composition(screen)).toEqual(['Telegram', 'Discord', 'YouTube'])
    await expect.element(handle).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(composition(screen)).toEqual(['Discord', 'Telegram', 'YouTube'])
    await expect.element(handle).toHaveFocus()
    await expect.element(screen.getByRole('menu')).not.toBeInTheDocument()
  })

  it('appends an existing row newly included by a live category after a reorder', async () => {
    const preview = stubPreview()
    const screen = await renderEditor({
      categories: [{ ...CATEGORIES[0]!, lists: ['discord'] }],
    })
    await settle()
    screen
      .getByRole('button', { name: /^Change priority of list Discord/ })
      .element()
      .focus()
    await userEvent.keyboard('{ArrowDown}')
    await screen.rerender({ categories: CATEGORIES })
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(
      screen
        .getByRole('button', { name: COMPOSED })
        .elements()
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'Change priority of list YouTube, position 1',
      'Change priority of list Discord, position 2',
      'Change priority of list Telegram, position 3',
    ])

    // The server appends new members after the explicit priority (ADR 0036).
    const selection = {
      categories: ['communication'],
      priority: ['youtube', 'discord'],
    }
    const last = preview.mock.lastCall as unknown[] | undefined
    expect(JSON.parse(String((last?.[1] as RequestInit).body))).toMatchObject(
      selection,
    )
    await screen.getByRole('button', { name: SAVE }).click()
    expect(screen.emitted('save')?.at(-1)?.[1]).toMatchObject(selection)
  })

  it('saves the displayed order after moving past an unchecked list and selecting it again', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()
    await screen
      .getByRole('checkbox', { name: 'Remove Telegram from the profile' })
      .click()
    screen
      .getByRole('button', { name: /^Change priority of list Discord/ })
      .element()
      .focus()
    await userEvent.keyboard('{ArrowDown}')
    await screen
      .getByRole('checkbox', { name: 'Add Telegram to the profile' })
      .click()
    expect(
      screen
        .getByRole('button', { name: COMPOSED })
        .elements()
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'Change priority of list Telegram, position 1',
      'Change priority of list YouTube, position 2',
      'Change priority of list Discord, position 3',
    ])
    await screen.getByRole('button', { name: SAVE }).click()
    expect(screen.emitted('save')?.at(-1)?.[1]).toMatchObject({
      priority: ['telegram', 'youtube', 'discord'],
    })
  })

  it('saves the priority changed with the keyboard drag handle', async () => {
    stubPreview()
    const screen = await renderEditor()
    await settle()

    const handle = screen.getByRole('button', {
      name: 'Change priority of list Discord, position 1',
    })
    handle.element().focus()
    await userEvent.keyboard('{ArrowDown}')
    await screen.getByRole('button', { name: SAVE }).click()

    expect(screen.emitted('save')?.at(-1)?.[1]).toMatchObject({
      priority: ['telegram', 'discord', 'youtube'],
    })
  })
})
