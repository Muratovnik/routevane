import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render, type RenderResult } from 'vitest-browser-vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

import { forgetForecastObservations } from '@/entities/profile-composition/model/forecast'
import { invalidateCatalogCache } from '@/shared/api/catalog'
import { useLocale } from '@/shared/i18n/useLocale'
import { useSurfacePreferences } from '@/shared/model/useSurfacePreferences'

import CreateProfile from '@/features/create-profile/ui/CreateProfile.vue'

const SUBMIT = 'Create and prepare'
const TARGET_FIELD = 'Format'
const SETTINGS = 'Profile settings'
const OVERFLOW_WARNING = 'Cannot hold this profile'

const CHOSEN =
  /^Change priority of list (?<list>.+), position (?<position>\d+)$/

const CATALOG_PAYLOAD = {
  lists: ['discord', 'limit-fixture'],
  default_priority: ['limit-fixture', 'discord'],
  list_details: [
    { id: 'discord', title: 'Discord', categories: [] },
    { id: 'limit-fixture', title: 'Limit fixture', categories: [] },
  ],
  categories: [],
}

const target = (
  id: string,
  title: string,
  kind: 'router' | 'app',
): Record<string, unknown> => ({
  id,
  title,
  kind,
  format_key: `${id}-v1`,
  renderer_id: 'keenetic-route-bat',
  file_extension: 'bat',
  manual_installation_hint: 'Install it by hand.',
  manual_installation_steps: ['Install it by hand.'],
})

const TARGETS_PAYLOAD = {
  targets: [
    target('keenetic', 'Keenetic', 'router'),
    target('limited-fixture', 'Limited fixture', 'app'),
    target('singbox', 'sing-box', 'app'),
  ],
}

// The one-rule format cannot hold the two rules this list needs; the other
// two can. These are the same numbers the browser fixture produces.
const FORECAST_PAYLOAD = {
  targets: [
    {
      target_id: 'keenetic',
      maximum_rules: 1024,
      projected_rules: 2,
      fits: true,
      per_list: [{ list_id: 'limit-fixture', rules: 2 }],
    },
    {
      target_id: 'limited-fixture',
      maximum_rules: 1,
      projected_rules: 2,
      fits: false,
      per_list: [{ list_id: 'limit-fixture', rules: 2 }],
    },
    {
      target_id: 'singbox',
      maximum_rules: 8192,
      projected_rules: 2,
      fits: true,
      per_list: [{ list_id: 'limit-fixture', rules: 2 }],
    },
  ],
}

const json = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

// A composition nothing has ever observed is not malformed; the service simply
// cannot answer it yet, and says so with 404.
const unobserved = (): Response =>
  json({ error: 'nothing observed for this composition' }, 404)

type Network = {
  catalog?: () => Promise<Response> | Response
  create?: () => Promise<Response>
  preview?: () => Promise<Response>
  refresh?: () => Promise<Response>
}

const stubNetwork = (overrides: Network = {}, targets = TARGETS_PAYLOAD) => {
  const fetchMock = vi.fn((input: unknown) => {
    const path = String(input)
    if (path === '/v1/profiles' && overrides.create) return overrides.create()
    if (path === '/v1/lists')
      return Promise.resolve(overrides.catalog?.() ?? json(CATALOG_PAYLOAD))
    if (path === '/v1/targets') return Promise.resolve(json(targets))
    if (path === '/v1/deployments/targets')
      return Promise.resolve(json({ targets: [] }))
    if (path === '/v1/profiles/preview')
      return (
        overrides.preview ?? (() => Promise.resolve(json(FORECAST_PAYLOAD)))
      )()
    if (path.endsWith('/refresh'))
      return (
        overrides.refresh ?? (() => Promise.resolve(json({ refresh: {} })))
      )()
    return Promise.reject(new Error(`unexpected request ${path}`))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const previewCalls = (fetchMock: { mock: { calls: unknown[][] } }): string[] =>
  fetchMock.mock.calls
    .filter((call) => String(call[0]) === '/v1/profiles/preview')
    .map((call) => String((call[1] as RequestInit | undefined)?.body ?? ''))

const refreshCalls = (fetchMock: { mock: { calls: unknown[][] } }): string[] =>
  fetchMock.mock.calls
    .map((call) => String(call[0]))
    .filter((path) => path.endsWith('/refresh'))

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

const renderComposer = () => render(CreateProfile)

// The table and the announced priority must agree, including after a reread.
const composition = (screen: RenderResult<unknown>): string[] =>
  screen
    .getByRole('button', { name: CHOSEN })
    .elements()
    .map((handle, index) => {
      const row = CHOSEN.exec(handle.getAttribute('aria-label') ?? '')?.groups
      expect(Number(row?.position)).toBe(index + 1)
      return row?.list ?? ''
    })

const chooseList = (screen: RenderResult<unknown>, title: string) =>
  screen.getByRole('checkbox', { name: `Add ${title} to the profile` }).click()

const dropList = (screen: RenderResult<unknown>, title: string) =>
  screen
    .getByRole('checkbox', { name: `Remove ${title} from the profile` })
    .click()

// The format list is a portalled overlay opened to be read, which is also how
// an operator meets every format's size.
const openTargets = async (screen: RenderResult<unknown>): Promise<void> => {
  await screen.getByLabelText(TARGET_FIELD).click()
  await expect.element(screen.getByRole('listbox')).toBeVisible()
}

const chooseTarget = async (
  screen: RenderResult<unknown>,
  label: string,
): Promise<void> => {
  await openTargets(screen)
  await screen.getByRole('option', { name: new RegExp(`^${label}`) }).click()
}

describe('CreateProfile forecast', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    invalidateCatalogCache()
    forgetForecastObservations()
    useLocale().setLocale('en')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps all 129 selections until the operator narrows them to 128', async () => {
    const lists = Array.from(
      { length: 129 },
      (_, index) => `list-${100 + index}`,
    )
    const request = stubNetwork({
      catalog: () =>
        json({
          lists,
          list_details: lists.map((id) => ({ id, title: id, categories: [] })),
          categories: [],
        }),
    })
    const screen = await renderComposer()
    await settle()
    await chooseTarget(screen, 'Keenetic')
    await screen
      .getByRole('checkbox', { name: 'Select or clear all visible lists' })
      .click()
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(previewCalls(request)).toHaveLength(0)
    expect(composition(screen)).toHaveLength(129)
    await expect
      .element(screen.getByText(/129 lists selected, limit 128/))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: SUBMIT }))
      .toBeDisabled()
    await dropList(screen, 'list-228')
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(JSON.parse(previewCalls(request)[0]!).lists).toHaveLength(128)
    await expect
      .element(screen.getByText(/129 lists selected, limit 128/))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: SUBMIT }))
      .toBeEnabled()
  })

  it('distinguishes a server-side selection limit from a failed forecast', async () => {
    const request = stubNetwork({
      preview: () =>
        Promise.resolve(
          json(
            {
              error: 'operation failed',
              code: 'profile_priority_limit',
              projected_lists: 132,
              maximum_lists: 128,
            },
            422,
          ),
        ),
    })
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Discord')
    await chooseTarget(screen, 'Keenetic')
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(previewCalls(request)).toHaveLength(1)
    await expect
      .element(screen.getByText(/132 lists selected, limit 128/))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: SUBMIT }))
      .toBeDisabled()
    expect(refreshCalls(request)).toHaveLength(0)
  })

  it('offers Settings instead of an unusable format field when every format is hidden', async () => {
    stubNetwork()
    const preferences = useSurfacePreferences()
    const formats = ['keenetic', 'limited-fixture', 'singbox']
    try {
      formats.forEach((id) => preferences.setTargetHidden(id, true))
      const screen = await renderComposer()
      await settle()
      await expect
        .element(screen.getByText('No formats available'))
        .toBeVisible()
      await expect
        .element(screen.getByRole('link', { name: 'Settings' }))
        .toHaveAttribute('href', '/settings')
      const submit = screen.getByRole('button', { name: SUBMIT })
      await expect.element(submit).toBeDisabled()
      preferences.setTargetHidden('keenetic', false)
      await expect.element(submit).toBeEnabled()
      await expect.element(screen.getByLabelText(TARGET_FIELD)).toBeVisible()
    } finally {
      formats.forEach((id) => preferences.setTargetHidden(id, false))
    }
  })

  it('lets an untouched list handoff leave, protects the draft and waits for creation before routing', async () => {
    vi.useRealTimers()
    const stored = Promise.withResolvers<Response>()
    const create = vi.fn(() => stored.promise)
    stubNetwork({ create })
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/new',
          component: CreateProfile,
          props: {
            initialList: 'discord',
            onCreated: (profile: string, targetID: string) => {
              void router.push('/' + profile + '#setup=' + targetID)
            },
          },
        },
        { path: '/:page', component: { render: () => null } },
      ],
    })
    await router.push('/new')
    const screen = await render(RouterView, { global: { plugins: [router] } })
    const name = screen.getByLabelText('Name')
    await expect.element(name).toHaveValue('Discord')
    await router.push('/lists')
    expect(router.currentRoute.value.path).toBe('/lists')
    expect(confirm).not.toHaveBeenCalled()
    await router.push('/new')
    await expect.element(name).toHaveValue('Discord')
    await name.fill('Unsaved')
    await router.push('/lists')
    expect(router.currentRoute.value.path).toBe('/new')
    expect(confirm).toHaveBeenCalledOnce()
    await expect.element(name).toHaveValue('Unsaved')
    await chooseTarget(screen, 'Keenetic')
    await screen.getByRole('button', { name: SUBMIT }).click()
    expect(create).toHaveBeenCalledOnce()
    await router.push('/lists')
    expect(router.currentRoute.value.path).toBe('/new')
    expect(confirm).toHaveBeenCalledOnce()
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)
    stored.resolve(
      json({
        profile: {
          id: 'stored',
          name: 'Unsaved',
          lists: ['discord'],
          categories: [],
          exclusions: [],
          created_at: '2026-09-12T12:00:00Z',
          updated_at: '2026-09-12T12:00:00Z',
        },
      }),
    )
    await expect
      .poll(() => router.currentRoute.value.fullPath)
      .toBe('/stored#setup=keenetic')
    expect(confirm).toHaveBeenCalledOnce()
  })

  it('shows no projected size or progress for a target that has not been chosen', async () => {
    stubNetwork()
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Discord')
    const settings = screen.getByRole('complementary', { name: SETTINGS })
    expect(settings.element().textContent).not.toContain('Calculating…')
    await chooseTarget(screen, 'Keenetic')
    expect(settings.element().textContent).toContain('Calculating…')
  })

  it('asks once the draft settles and states each format against its bound', async () => {
    const fetchMock = stubNetwork()
    const screen = await renderComposer()
    await settle()

    // An empty draft has nothing to weigh, and the endpoint refuses it.
    expect(previewCalls(fetchMock)).toEqual([])

    await chooseList(screen, 'Limit fixture')
    await vi.advanceTimersByTimeAsync(400)
    await settle()
    expect(previewCalls(fetchMock)).toEqual([])

    await vi.advanceTimersByTimeAsync(200)
    await settle()
    expect(previewCalls(fetchMock)).toEqual([
      JSON.stringify({
        lists: ['limit-fixture'],
        categories: [],
        exclusions: [],
        list_domains: {},
        priority: ['limit-fixture'],
      }),
    ])

    // Every format states what this draft would weigh in it, against its own
    // bound, before one is chosen. Four figures are read as a quantity, not as
    // a serial number, so the bound carries this locale's group separator.
    await openTargets(screen)
    await expect
      .element(screen.getByText('≈ 2 of 1,024 rules', { exact: false }))
      .toBeVisible()
    await expect
      .element(screen.getByText('≈ 2 of 1 rules', { exact: false }))
      .toBeVisible()
    await expect
      .element(screen.getByText(OVERFLOW_WARNING, { exact: false }).first())
      .toBeVisible()
  })

  // The profile is named before it is filled in. The name field asked last while
  // proposing itself from the catalog above it, which read as a summary of what
  // had been picked rather than as the first thing the form wants.
  it('keeps the editable proposed name in profile settings', async () => {
    stubNetwork()
    const screen = await renderComposer()
    await settle()

    const settings = screen.getByRole('complementary', { name: SETTINGS })
    await expect.element(settings.getByLabelText('Name')).toBeVisible()

    await chooseList(screen, 'Discord')
    await expect.element(screen.getByLabelText('Name')).toHaveValue('Discord')
  })

  it('applies library priority in the table and removes by checkbox', async () => {
    stubNetwork()
    const screen = await renderComposer()
    await settle()

    await expect
      .element(screen.getByRole('complementary', { name: SETTINGS }))
      .toBeVisible()
    // The composition is the picker's own table rather than a second list
    // beside it.
    await expect
      .element(screen.getByRole('region', { name: 'In the profile' }))
      .not.toBeInTheDocument()

    await chooseList(screen, 'Discord')
    await chooseList(screen, 'Limit fixture')
    expect(composition(screen)).toEqual(['Limit fixture', 'Discord'])
    await expect
      .element(screen.getByText('Choose a format to check overlaps').first())
      .toBeVisible()
    await expect
      .element(screen.getByText('Overlaps unknown'))
      .not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' }).all()).toEqual([])

    await dropList(screen, 'Limit fixture')
    expect(composition(screen)).toEqual(['Discord'])
  })

  it('adopts a reread library order until the profile order is edited', async () => {
    const library = { priority: ['limit-fixture', 'discord'] }
    stubNetwork({
      catalog: () =>
        json({ ...CATALOG_PAYLOAD, default_priority: library.priority }),
    })
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Discord')
    await chooseList(screen, 'Limit fixture')
    expect(composition(screen)).toEqual(['Limit fixture', 'Discord'])

    // Landing on a control focuses this window, which is itself a reason to
    // re-read: let those reads finish before the library changes underneath.
    await settle()
    await settle()

    library.priority = ['discord', 'limit-fixture']
    window.dispatchEvent(new Event('focus'))
    // Returning to the window re-reads the catalog, which is a round trip
    // through the browser's own queue rather than a tick of the fake clock.
    await vi.waitFor(async () => {
      await settle()
      expect(composition(screen)).toEqual(['Discord', 'Limit fixture'])
    })

    // An edited order is the operator's own, so a later reread leaves it alone.
    const handle = screen.getByRole('button', {
      name: 'Change priority of list Discord, position 1',
    })
    handle.element().focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(composition(screen)).toEqual(['Limit fixture', 'Discord'])

    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(composition(screen)).toEqual(['Limit fixture', 'Discord'])
    await dropList(screen, 'Limit fixture')
    await chooseList(screen, 'Limit fixture')
    expect(composition(screen)).toEqual(['Limit fixture', 'Discord'])
  })

  it('uses guarded same-window navigation for a library link in the desktop app', async () => {
    vi.stubGlobal('routevaneDesktop', {})
    stubNetwork({
      catalog: () => json({ lists: [], list_details: [], categories: [] }),
    })
    const screen = await renderComposer()
    await settle()
    const open = screen.getByRole('link', { name: 'Open lists' })
    await expect.element(open).toHaveAttribute('href', '/lists')
    await expect.element(open).not.toHaveAttribute('target')
  })

  it('lets an empty library recover on return and retains settings through another empty result', async () => {
    const empty = { lists: [], list_details: [], categories: [] }
    let catalog: unknown = empty
    stubNetwork({ catalog: () => json(catalog) })
    const screen = await renderComposer()
    await settle()
    const open = screen.getByRole('link', { name: 'Open lists' })
    await expect.element(open).toHaveAttribute('href', '/lists')
    await expect.element(open).toHaveAttribute('target', '_blank')
    catalog = CATALOG_PAYLOAD
    window.dispatchEvent(new Event('focus'))
    await settle()
    await chooseList(screen, 'Discord')
    await chooseTarget(screen, 'Keenetic')
    await screen.getByLabelText('Name').fill('Keep me')

    catalog = empty
    window.dispatchEvent(new Event('focus'))
    await settle()
    await expect.element(open).toBeVisible()
    await expect.element(screen.getByText('Catalog is empty')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: SUBMIT }))
      .not.toBeInTheDocument()

    catalog = CATALOG_PAYLOAD
    window.dispatchEvent(new Event('focus'))
    await settle()
    await expect.element(screen.getByLabelText('Name')).toHaveValue('Keep me')
    await expect
      .element(screen.getByLabelText(TARGET_FIELD))
      .toHaveTextContent('Keenetic')
    expect(composition(screen)).toEqual([])
  })

  it('names a removed selection even behind a filter and forecasts only the surviving draft', async () => {
    let catalog = CATALOG_PAYLOAD
    const fetchMock = stubNetwork({ catalog: () => json(catalog) })
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Discord')
    await chooseList(screen, 'Limit fixture')
    const search = screen.getByRole('searchbox', { name: 'Find a list' })
    await search.fill('Limit')
    await settle()

    catalog = {
      lists: ['limit-fixture'],
      list_details: [CATALOG_PAYLOAD.list_details[1]!],
      default_priority: ['limit-fixture'],
      categories: [],
    }
    window.dispatchEvent(new Event('focus'))
    await settle()
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(JSON.parse(previewCalls(fetchMock).at(-1)!)).toMatchObject({
      lists: ['limit-fixture'],
      priority: ['limit-fixture'],
    })
    await expect
      .element(screen.getByLabelText('Name'))
      .toHaveValue('Limit fixture')
    await expect.element(search).toHaveValue('Limit')
    await expect
      .element(
        screen.getByText('Removed from this draft after the library changed'),
      )
      .toBeVisible()
    await expect
      .element(screen.getByText('Discord', { exact: true }))
      .toBeVisible()
    await search.fill('')
    expect(composition(screen)).toEqual(['Limit fixture'])
  })

  // Several clicks in a row are one question, and only the answer to the last
  // one is allowed to land.
  it('collapses a burst of edits into a single read', async () => {
    const fetchMock = stubNetwork()
    const screen = await renderComposer()
    await settle()

    await chooseList(screen, 'Limit fixture')
    await vi.advanceTimersByTimeAsync(200)
    await chooseList(screen, 'Discord')
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    expect(previewCalls(fetchMock)).toEqual([
      JSON.stringify({
        lists: ['discord', 'limit-fixture'],
        categories: [],
        exclusions: [],
        list_domains: {},
        priority: ['limit-fixture', 'discord'],
      }),
    ])
  })

  it('does not use a previous overflow to block a smaller pending draft', async () => {
    stubNetwork()
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Discord')
    await chooseList(screen, 'Limit fixture')
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    await chooseTarget(screen, 'Limited fixture')
    const submit = screen.getByRole('button', { name: SUBMIT })
    await expect.element(submit).toBeDisabled()
    await dropList(screen, 'Discord')
    await settle()
    expect(submit.element()).not.toBeDisabled()
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    await expect.element(submit).toBeDisabled()
  })

  it('refuses the overflowing pair and offers one that fits', async () => {
    stubNetwork()
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Limit fixture')
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    // A format that holds the profile is created without comment, and the
    // chosen one keeps its size on the screen after the profile closes over it.
    const submit = screen.getByRole('button', { name: SUBMIT })
    await chooseTarget(screen, 'Keenetic')
    await expect.element(submit).toBeEnabled()
    await expect
      .element(screen.getByLabelText(TARGET_FIELD))
      .toHaveTextContent('Keenetic')
    await expect.element(screen.getByText('≈ 2 of 1,024 rules')).toBeVisible()

    await chooseTarget(screen, 'Limited fixture')
    await expect.element(submit).toBeDisabled()
    await expect
      .element(screen.getByText('The profile does not fit Limited fixture.'))
      .toBeVisible()
    await expect
      .element(screen.getByText('sing-box would fit.', { exact: false }))
      .toBeVisible()

    // The way out is one click, and it lands on the same choice the operator
    // would have had to find themselves.
    await screen.getByRole('button', { name: 'Choose sing-box' }).click()
    await expect
      .element(screen.getByLabelText(TARGET_FIELD))
      .toHaveTextContent('sing-box')
    await expect.element(submit).toBeEnabled()
  })

  it('explains which data is over budget when a small file would not publish', async () => {
    stubNetwork({
      preview: () =>
        Promise.resolve(
          json({
            targets: [
              {
                target_id: 'keenetic',
                maximum_rules: 1024,
                projected_rules: 12,
                fits: false,
                capacity_limit: {
                  kind: 'snapshot_bytes',
                  projected: 4941195,
                  maximum: 4194304,
                },
                per_list: [],
              },
            ],
          }),
        ),
    })
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Discord')
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    await chooseTarget(screen, 'Keenetic')
    await expect
      .element(screen.getByRole('button', { name: SUBMIT }))
      .toBeDisabled()
    await expect
      .element(
        screen.getByText(
          '≈ 12 of 1,024 rules · Build data 4,941,195 bytes, limit 4,194,304',
        ),
      )
      .toBeVisible()
    await expect
      .element(
        screen.getByText('Remove some lists or split them across profiles.'),
      )
      .toBeVisible()
  })

  it('states the group limit even when the rules fit and offers another format', async () => {
    const fetchMock = stubNetwork(
      {
        preview: () =>
          Promise.resolve(
            json({
              targets: [
                {
                  target_id: 'keenetic-dns',
                  maximum_rules: 38400,
                  projected_rules: 428,
                  fits: false,
                  capacity_limit: {
                    kind: 'groups',
                    projected: 129,
                    maximum: 128,
                  },
                  per_list: [],
                },
                FORECAST_PAYLOAD.targets[2],
              ],
            }),
          ),
      },
      {
        targets: [
          target('keenetic-dns', 'Keenetic DNS', 'router'),
          target('singbox', 'sing-box', 'app'),
        ],
      },
    )
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Discord')
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    await openTargets(screen)
    const dns = screen.getByRole('option', { name: /^Keenetic DNS/ })
    expect(dns.element().textContent).toContain('129 FQDN groups, limit 128')
    await dns.click()
    await expect
      .element(
        screen.getByText('≈ 428 of 38,400 rules · 129 FQDN groups, limit 128'),
      )
      .toBeVisible()
    const submit = screen.getByRole('button', { name: SUBMIT })
    await expect.element(submit).toBeDisabled()
    await screen.getByRole('button', { name: 'Choose sing-box' }).click()
    await expect.element(submit).toBeEnabled()
    expect(JSON.parse(previewCalls(fetchMock)[0]!)).not.toHaveProperty(
      'fqdn_group_prefix',
    )
  })

  // A composition nothing has observed is the flagship case: a fresh install
  // where the operator picks «Видео» and the guard would otherwise stay silent
  // through exactly the pair it exists to refuse.
  it('observes an unread draft once and then asks again', async () => {
    const previews: string[] = []
    const fetchMock = stubNetwork({
      preview: () => {
        previews.push('preview')
        return Promise.resolve(
          previews.length === 1 ? unobserved() : json(FORECAST_PAYLOAD),
        )
      },
    })
    const screen = await renderComposer()
    await settle()

    await chooseList(screen, 'Limit fixture')
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    expect(refreshCalls(fetchMock)).toEqual(['/v1/lists/limit-fixture/refresh'])
    expect(previewCalls(fetchMock)).toHaveLength(2)

    await openTargets(screen)
    await expect
      .element(screen.getByText('≈ 2 of 1 rules', { exact: false }))
      .toBeVisible()
    await expect
      .element(screen.getByText(OVERFLOW_WARNING, { exact: false }).first())
      .toBeVisible()
  })

  // Once per list and once per draft. A catalog that genuinely cannot be
  // forecast costs one round trip, never a loop.
  it('never reads the same list twice, whatever the operator does next', async () => {
    const fetchMock = stubNetwork({
      preview: () => Promise.resolve(unobserved()),
    })
    const screen = await renderComposer()
    await settle()

    await chooseList(screen, 'Limit fixture')
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    // One refusal, one read, one re-ask — and the second refusal is final.
    expect(refreshCalls(fetchMock)).toEqual(['/v1/lists/limit-fixture/refresh'])
    expect(previewCalls(fetchMock)).toHaveLength(2)

    // A second list joins the draft: only the one never read is read.
    await chooseList(screen, 'Discord')
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    expect(refreshCalls(fetchMock)).toEqual([
      '/v1/lists/limit-fixture/refresh',
      '/v1/lists/discord/refresh',
    ])
    expect(previewCalls(fetchMock)).toHaveLength(4)

    // Taking it back out asks once more and reads nothing at all.
    await dropList(screen, 'Discord')
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    expect(refreshCalls(fetchMock)).toHaveLength(2)
    expect(previewCalls(fetchMock)).toHaveLength(5)

    await openTargets(screen)
    await expect
      .element(screen.getByText(OVERFLOW_WARNING, { exact: false }))
      .not.toBeInTheDocument()
  })

  it('lets a fresh edit supersede a retry that is still reading', async () => {
    const held = Promise.withResolvers<undefined>()
    const fetchMock = stubNetwork({
      preview: () => Promise.resolve(unobserved()),
      refresh: () => held.promise.then(() => json({ refresh: {} })),
    })
    const screen = await renderComposer()
    await settle()

    await chooseList(screen, 'Limit fixture')
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(previewCalls(fetchMock)).toHaveLength(1)

    // The draft moves on while the sources are still being read. The answer
    // that read was going to fetch no longer describes anything on screen.
    await chooseList(screen, 'Discord')
    held.resolve(undefined)
    await settle()

    expect(previewCalls(fetchMock)).toHaveLength(1)
  })

  it('lets one list retry a refused forecast without blocking creation', async () => {
    const fetchMock = stubNetwork({
      preview: () => Promise.resolve(json({ error: 'offline' }, 503)),
    })
    const screen = await renderComposer()
    await settle()

    await chooseList(screen, 'Limit fixture')
    await chooseTarget(screen, 'Limited fixture')
    await vi.advanceTimersByTimeAsync(600)
    await settle()

    await expect
      .element(screen.getByText(OVERFLOW_WARNING, { exact: false }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: SUBMIT }))
      .toBeEnabled()
    expect(previewCalls(fetchMock)).toHaveLength(1)
    await screen.getByRole('button', { name: 'Recalculate' }).click()
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    expect(previewCalls(fetchMock)).toHaveLength(2)
  })
  it('shows a stale library read, retries in place, and keeps the chosen draft', async () => {
    const catalogRead = vi
      .fn()
      .mockReturnValueOnce(json(CATALOG_PAYLOAD))
      .mockReturnValueOnce(json({ error: 'offline' }, 503))
      .mockReturnValue(json(CATALOG_PAYLOAD))
    stubNetwork({ catalog: catalogRead })
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Discord')
    await screen.getByLabelText('Name').fill('My unsaved profile')
    window.dispatchEvent(new Event('focus'))
    await settle()
    await expect
      .element(screen.getByText('The library could not be refreshed'))
      .toBeVisible()
    await screen.getByRole('button', { name: 'Retry', exact: true }).click()
    await settle()
    await expect
      .element(screen.getByText('The library could not be refreshed'))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByLabelText('Name'))
      .toHaveValue('My unsaved profile')
    await expect
      .element(
        screen.getByRole('checkbox', {
          name: 'Remove Discord from the profile',
        }),
      )
      .toBeChecked()
    expect(catalogRead).toHaveBeenCalledTimes(3)
  })

  // A missing field is not a reason to withdraw the button: pressing it says
  // what is missing beside each omission and moves the keyboard to the first.
  it('states every omission when create is pressed with nothing chosen', async () => {
    const fetchMock = stubNetwork()
    const screen = await renderComposer()
    await settle()

    const submit = screen.getByRole('button', { name: SUBMIT })
    await expect.element(submit).toBeEnabled()
    await expect
      .element(screen.getByText('Enter a name'))
      .not.toBeInTheDocument()

    await submit.click()
    await settle()

    await expect.element(screen.getByText('Enter a name')).toBeVisible()
    await expect.element(screen.getByText('Pick a format')).toBeVisible()
    await expect
      .element(screen.getByText('Select at least one list'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('textbox', { name: 'Name' }))
      .toHaveFocus()
    expect(
      (fetchMock.mock.calls as unknown[][]).some(
        ([path, init]) =>
          String(path) === '/v1/profiles' &&
          (init as RequestInit | undefined)?.method === 'POST',
      ),
    ).toBe(false)

    // Each message goes as soon as what it names is supplied.
    await chooseList(screen, 'Discord')
    await expect
      .element(screen.getByText('Select at least one list'))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByText('Enter a name'))
      .not.toBeInTheDocument()
  })

  // The act is the first item of the rail and as wide as the rail. What is
  // missing is said on a line above it, and only once create has been pressed.
  it('stands create alone and full width, with omissions stated above it', async () => {
    stubNetwork()
    const screen = await renderComposer()
    await settle()

    const submit = screen.getByRole('button', { name: SUBMIT })
    const rail = submit.element().closest('form')!.getBoundingClientRect()
    const alone = submit.element().getBoundingClientRect()
    expect(Math.abs(alone.width - rail.width)).toBeLessThanOrEqual(1)
    expect(alone.top - rail.top).toBeLessThanOrEqual(1)

    await submit.click()
    await settle()
    const said = screen.getByText('Select at least one list').element()
    expect(said.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      submit.element().getBoundingClientRect().top,
    )
  })

  // A format that cannot weigh every list still gets its profile; the screen
  // says beside create which lists keep its file from being published.
  it('says which lists keep the chosen format from publishing, and still allows create', async () => {
    stubNetwork({
      preview: () =>
        Promise.resolve(
          json({
            targets: [
              {
                incomplete_lists: ['limit-fixture'],
                target_id: 'keenetic',
                maximum_rules: 1024,
                projected_rules: 0,
                fits: false,
                per_list: [],
              },
            ],
          }),
        ),
    })
    const screen = await renderComposer()
    await settle()
    await chooseList(screen, 'Limit fixture')
    await vi.advanceTimersByTimeAsync(600)
    await settle()
    await chooseTarget(screen, 'Keenetic')
    await settle()

    await expect
      .element(
        screen.getByText(
          'The Keenetic file will not be published until these lists have usable data: Limit fixture',
        ),
      )
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: SUBMIT }))
      .toBeEnabled()
  })
})
