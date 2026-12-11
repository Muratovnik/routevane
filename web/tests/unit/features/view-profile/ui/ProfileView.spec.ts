import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { userEvent } from 'vitest/browser'
import { defineComponent, h } from 'vue'
import {
  createMemoryHistory,
  createRouter,
  RouterView,
  useRoute as readRoute,
} from 'vue-router'

import {
  usePublishedProfile,
  type FreshBuild,
} from '@/entities/profile-build/model/publishedProfile'
import { invalidateCatalogCache } from '@/shared/api/catalog'
import { useLocale } from '@/shared/i18n/useLocale'

import ProfileView from '@/features/view-profile/ui/ProfileView.vue'

import { installFetch, TIMESTAMP } from '../support/profileService'

const LOADING = 'Loading the profile…'
const NO_ANSWER =
  'The local service did not answer. Check that Routevane is running.'
const ERROR_ANSWER =
  'The service received the request but answered with an error. Try again.'

const renderRoute = (realOutputs = false) =>
  render(ProfileView, {
    props: { profileId: 'profile-1' },
    global: {
      stubs: {
        ProfileEditor: true,
        OutputsPanel: !realOutputs,
        RvMenu: true,
        RvInfoTip: true,
        RvSelect: !realOutputs,
        NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
      },
    },
  })

beforeEach(() => {
  invalidateCatalogCache()
  usePublishedProfile().clear()
  useLocale().setLocale('en')
  // The screen asks whether this render is the document's first one, because
  // it only moves the keyboard to the title when the operator arrived here
  // from somewhere else. A mounted component is that later arrival.
  vi.stubGlobal('useNuxtApp', () => ({ isHydrating: false }))
  vi.stubGlobal('useRoute', () => ({ hash: '' }))
  vi.stubGlobal('useRouter', () => ({
    replace: vi.fn(async () => {}),
    push: vi.fn(async () => {}),
  }))
})

afterEach(() => vi.unstubAllGlobals())

describe('profile screen read boundaries', () => {
  it('carries the unavailable secret store through to Publishing without removing manual send', async () => {
    installFetch({ boundDevice: true })
    const screen = await renderRoute(true)

    await screen.getByRole('tab', { name: 'Publishing' }).click()
    const publishing = screen.getByRole('tabpanel', { name: 'Publishing' })
    // The choice is named by the connection alone; the cell states nothing
    // else, and Send stays an icon named for the format.
    await expect
      .element(publishing.getByLabelText('Connection for Keenetic'))
      .toHaveTextContent('Home router')
    await expect
      .element(publishing.getByLabelText('Connection for Keenetic'))
      .not.toHaveTextContent('·')
    await expect
      .element(publishing.getByText('Automatic delivery is off'))
      .not.toBeInTheDocument()
    await expect
      .element(publishing.getByRole('button', { name: 'Send Keenetic' }))
      .toBeEnabled()
  })

  it('shows loading, then a failed read with retry, then the recovered profile', async () => {
    const held = Promise.withResolvers<undefined>()
    const { scenario } = installFetch({
      holdRoute: held.promise,
      routeStatus: 503,
    })
    const screen = await renderRoute()

    const loading = screen.getByRole('status', { name: LOADING })
    await expect.element(loading).toBeVisible()
    await expect.element(loading).toHaveAttribute('aria-busy', 'true')
    await expect
      .element(screen.getByRole('heading', { level: 1 }))
      .toHaveTextContent('Profile')
    // The skeleton stands in place of a notice: nothing is reported about the
    // profile until the read has actually answered.
    expect(screen.getByRole('status').all()).toHaveLength(1)

    held.resolve(undefined)

    await expect
      .element(screen.getByText('Profiles are unavailable'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('heading', { level: 1 }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: 'Profiles' }))
      .toHaveAttribute('href', '/')
    await expect
      .element(screen.getByText('Profile not found'))
      .not.toBeInTheDocument()

    scenario.routeStatus = 200
    await screen.getByRole('button').click()

    await expect
      .element(screen.getByRole('heading', { level: 1 }))
      .toHaveTextContent('Known profile')
    await expect
      .element(screen.getByText('Profiles are unavailable'))
      .not.toBeInTheDocument()
  })

  it('tells an error answer from a lost request when the read fails', async () => {
    installFetch({ routeStatus: 500 })
    const answered = await renderRoute()
    await expect.element(answered.getByText(ERROR_ANSWER)).toBeVisible()
    await expect.element(answered.getByText(NO_ANSWER)).not.toBeInTheDocument()
    answered.unmount()

    // The same read, lost on the way: nothing answered, so the service is the
    // thing to check.
    const lost = Promise.withResolvers<undefined>()
    installFetch({ holdRoute: lost.promise })
    const silent = await renderRoute()
    lost.reject(new TypeError('Failed to fetch'))
    await expect.element(silent.getByText(NO_ANSWER)).toBeVisible()
    await expect.element(silent.getByText(ERROR_ANSWER)).not.toBeInTheDocument()
  })

  it('renders a true 404 without advertising a retry or editable profile', async () => {
    installFetch({ routeStatus: 404 })
    const screen = await renderRoute()

    await expect.element(screen.getByText('Profile not found')).toBeVisible()
    await expect
      .element(screen.getByRole('heading', { level: 1, name: 'Profile' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: 'Profiles' }))
      .toHaveAttribute('href', '/')
    // A profile that does not exist offers neither a retry nor anything to edit.
    expect(screen.getByRole('button').all()).toHaveLength(0)
    await expect.element(screen.getByRole('tablist')).not.toBeInTheDocument()
  })

  it('keeps file and diagnostics failures distinct from an unpublished profile', async () => {
    installFetch({ diagnosticsStatus: 503, fileStatus: 503 })
    const screen = await renderRoute()

    await screen.getByRole('tab', { name: 'File' }).click()
    const filePanel = screen.getByRole('tabpanel', { name: 'File' })
    await expect.element(filePanel).toMatchTextContent('The file was not read')
    await expect.element(filePanel).not.toMatchTextContent('no published file')

    await screen.getByRole('tab', { name: 'Diagnostics' }).click()
    await expect
      .element(screen.getByRole('tabpanel', { name: 'Diagnostics' }))
      .toMatchTextContent('Diagnostics unavailable')
    await expect
      .element(screen.getByRole('heading', { level: 1 }))
      .toHaveTextContent('Known profile')
  })

  it('states that an unpublished connection has no file or diagnostics without fetching them', async () => {
    const { fetchMock } = installFetch({ published: false })
    const screen = await renderRoute()

    for (const tab of ['File', 'Diagnostics']) {
      await screen.getByRole('tab', { name: tab }).click()
      await expect
        .element(screen.getByRole('tabpanel', { name: tab }))
        .toMatchTextContent('This profile has no published file.')
    }
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          String(url).startsWith('/v1/artifacts/') ||
          String(url).startsWith('/v1/snapshots/'),
      ),
    ).toBe(false)
  })

  it('labels a retained verified file as stale after a failed rebuild and can still read it', async () => {
    installFetch({ failedRebuild: true })
    const screen = await renderRoute()

    await expect
      .element(screen.getByText('Showing the previous verified file'))
      .toBeVisible()

    await screen.getByRole('tab', { name: 'File' }).click()
    await expect
      .element(screen.getByRole('tabpanel', { name: 'File' }))
      .toMatchTextContent('verified bytes')

    await screen.getByRole('tab', { name: 'Diagnostics' }).click()
    await expect
      .element(screen.getByRole('tabpanel', { name: 'Diagnostics' }))
      .toMatchTextContent('No exclusions: every rule entered the file.')
  })

  it('pairs each failed format with its own reason and keeps one retry', async () => {
    installFetch({
      failedRebuild: true,
      failureCode: 'source_unavailable',
      secondFailure: true,
    })
    const screen = await renderRoute()
    const status = screen
      .getByRole('status')
      .filter({ hasText: 'Other format' })
    const limited = status
      .getByRole('listitem')
      .filter({ hasText: 'Other format' })
    const stale = status.getByRole('listitem').filter({ hasText: 'Keenetic' })
    await expect.element(limited).toMatchTextContent('200 rules')
    await expect.element(limited).not.toMatchTextContent('current data')
    await expect.element(stale).toMatchTextContent('current data')
    await expect.element(stale).not.toMatchTextContent('200 rules')
    await expect
      .element(status.getByRole('button', { name: 'Rebuild files' }))
      .toBeVisible()
  })

  // A build refused for incomplete coverage names each list it could not
  // cover, as a link to that list in the library, so the operator can go to
  // the list that needs its sources looked at.
  it.each([
    ['en', 'A required part of these lists has no rules in this format:'],
    ['ru', 'Обязательная часть этих списков не покрыта правилами формата:'],
  ] as const)(
    'links the uncovered lists to the library in %s',
    async (language, lead) => {
      useLocale().setLocale(language)
      installFetch({
        failedRebuild: true,
        failureCode: 'partial_coverage',
        failureLists: [
          { id: 'delta', title: 'Дельта' },
          { id: 'custom-0102030405060708', title: 'Мой список' },
        ],
      })
      const screen = await renderRoute()

      await expect.element(screen.getByText(lead)).toBeVisible()
      await expect
        .element(screen.getByRole('link', { name: 'Дельта' }))
        .toHaveAttribute('href', '/lists#list=delta')
      await expect
        .element(screen.getByRole('link', { name: 'Мой список' }))
        .toHaveAttribute('href', '/lists#list=custom-0102030405060708')
    },
  )

  // An attempt recorded before the service named the lists, or a coverage
  // failure that carries none, still says what it can without inventing lists.
  it('keeps the sentence alone when a coverage failure names no list', async () => {
    installFetch({ failedRebuild: true, failureCode: 'partial_coverage' })
    const screen = await renderRoute()

    await expect
      .element(
        screen.getByText(
          'A required part of one of the lists is not covered by rules in this format. Refresh the list sources and rebuild.',
        ),
      )
      .toBeVisible()
    await expect
      .element(
        screen.getByText('A required part of these lists has no rules', {
          exact: false,
        }),
      )
      .not.toBeInTheDocument()
  })

  it('lists no uncovered list under another failure', async () => {
    installFetch({
      failedRebuild: true,
      failureCode: 'source_failed',
      failureLists: [{ id: 'delta', title: 'Дельта' }],
    })
    const screen = await renderRoute()

    await expect.element(screen.getByText('Format not updated')).toBeVisible()
    await expect
      .element(screen.getByRole('link', { name: 'Дельта' }))
      .not.toBeInTheDocument()
  })
})

it('keeps the saved schedule on refusal and retries the requested interval', async () => {
  const { scenario, fetchMock } = installFetch()
  const screen = await renderRoute(true)
  await screen.getByRole('tab', { name: 'Publishing' }).click()
  const schedule = screen.getByRole('combobox', {
    name: 'Source refresh',
    exact: true,
  })
  await schedule.click()
  await screen.getByRole('option', { name: 'Daily', exact: true }).click()
  await expect
    .element(screen.getByText('The schedule was not changed'))
    .toBeVisible()
  await expect.element(schedule).toHaveTextContent('As in settings')
  scenario.scheduleStatus = 200
  await screen.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect.element(schedule).toHaveTextContent('Daily')
  await expect
    .element(screen.getByText('The schedule was not changed'))
    .not.toBeInTheDocument()
  expect(
    fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith('/schedule'),
    ),
  ).toHaveLength(2)
})

// The header states the files' condition only while something is missing or
// wrong; every other state has a notice of its own, and a profile whose formats
// are built and current says nothing there.
describe('profile header status', () => {
  const headerText = async (
    screen: Awaited<ReturnType<typeof renderRoute>>,
  ): Promise<string> => {
    const title = screen.getByRole('heading', {
      level: 1,
      name: 'Known profile',
    })
    await expect.element(title).toBeVisible()
    return title.element().closest('header')?.textContent ?? ''
  }

  it('carries no status for a profile whose formats are published', async () => {
    installFetch()
    const screen = await renderRoute()

    const header = await headerText(screen)
    expect(header).not.toMatch(/published|failed|Archived/i)
  })

  it('says so when nothing is published and nothing failed', async () => {
    installFetch({ published: false })
    const screen = await renderRoute()

    expect(await headerText(screen)).toContain('No published files')
  })

  it('names a first build that published nothing, with its notice below', async () => {
    installFetch({ failedRebuild: true, published: false })
    const screen = await renderRoute()

    expect(await headerText(screen)).toContain('Build failed')
    await expect
      .element(screen.getByRole('button', { name: 'Rebuild files' }))
      .toBeVisible()
  })

  it('leaves a failed refresh of a published file to its notice', async () => {
    installFetch({ failedRebuild: true })
    const screen = await renderRoute()

    expect(await headerText(screen)).not.toMatch(/failed/i)
    await expect.element(screen.getByText('Format not updated')).toBeVisible()
  })
})

describe('profile menu', () => {
  it('draws a glyph on every item, «Add a format…» included', async () => {
    installFetch()
    const screen = await render(ProfileView, {
      props: { profileId: 'profile-1' },
      global: {
        stubs: {
          OutputsPanel: true,
          ProfileEditor: true,
          RvInfoTip: true,
          NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
        },
      },
    })

    await screen
      .getByRole('button', { name: 'Actions for profile Known profile' })
      .click()
    await expect
      .element(screen.getByRole('menuitem', { name: /Add a format…/ }))
      .toBeVisible()
    expect(
      screen.getByRole('menuitem', { name: 'Export to file' }).all(),
    ).toHaveLength(0)
    const unmarked = screen
      .getByRole('menuitem')
      .all()
      .filter(
        (item) =>
          item.element().querySelector('[data-testid="rv-icon"]') === null,
      )
      .map((item) => item.element().textContent?.trim())
    expect(unmarked).toEqual([])
  })
})

describe('subscription link block', () => {
  let issued = 0
  // Every case issues a link of its own: the tab remembers which links it has
  // already opened the block for, and a case is not the setup of the next one.
  const link = (): string => {
    issued += 1
    return `http://example.test/v1/subscriptions/rv1.secret${issued}`
  }
  const build = (subscriptionURL: string): FreshBuild => ({
    output: {
      id: 'output-1',
      profileID: 'profile-1',
      targetID: 'keenetic',
      deviceID: '',
      keepAddresses: false,
    },
    subscriptionURL,
    artifactID: 'artifact-1',
    artifactHash: 'fixture-hash',
    snapshotID: 'snapshot-1',
    contentCreatedAt: TIMESTAMP,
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
  const summary = (screen: Awaited<ReturnType<typeof renderRoute>>) =>
    screen.getByRole('button', { name: 'Subscription link · Keenetic' })

  it('stays collapsed on a later visit to a link already shown, and opens by itself for a new one', async () => {
    installFetch()
    const first = link()
    usePublishedProfile().publish(build(first))
    const arrival = await renderRoute()
    await expect
      .element(summary(arrival))
      .toHaveAttribute('aria-expanded', 'true')
    await arrival.unmount()

    const later = await renderRoute()
    await expect.element(summary(later)).toBeVisible()
    await expect
      .element(summary(later))
      .toHaveAttribute('aria-expanded', 'false')
    // The link is the only moment the secret can be read: issuing another
    // opens the block on the page that is open.
    usePublishedProfile().publish(build(link()))
    await expect
      .element(summary(later))
      .toHaveAttribute('aria-expanded', 'true')
  })

  // A link counts as shown only once its block has been on the page: a page
  // left before the profile loaded has shown nobody anything, and the link,
  // readable once, must still open the block on the next visit. (Today the
  // link only becomes known together with the loaded profile, so this guards
  // the invariant rather than a reachable window.)
  it('opens on the next visit when the page was left before the profile loaded', async () => {
    const held = Promise.withResolvers<undefined>()
    installFetch({ holdRoute: held.promise })
    usePublishedProfile().publish(build(link()))
    const early = await renderRoute()
    await expect
      .element(early.getByRole('status', { name: LOADING }))
      .toBeVisible()
    expect(summary(early).elements()).toHaveLength(0)
    await early.unmount()
    held.resolve(undefined)

    installFetch()
    const later = await renderRoute()
    await expect
      .element(summary(later))
      .toHaveAttribute('aria-expanded', 'true')
  })

  it('opens when a link is reissued while the page is open', async () => {
    installFetch()
    const screen = await renderRoute()
    await expect
      .element(screen.getByRole('heading', { level: 1, name: 'Known profile' }))
      .toBeVisible()
    await expect.element(summary(screen)).not.toBeInTheDocument()

    usePublishedProfile().publish(build(link()))
    await expect
      .element(summary(screen))
      .toHaveAttribute('aria-expanded', 'true')
    await expect
      .element(screen.getByRole('button', { name: 'Copy', exact: true }))
      .toBeVisible()
  })

  it('masks the link again once the block is collapsed', async () => {
    installFetch()
    const secret = link()
    usePublishedProfile().publish(build(secret))
    const screen = await renderRoute()
    const region = screen.getByRole('region', {
      name: 'Subscription link · Keenetic',
    })

    await expect.element(region).not.toMatchTextContent('rv1.')
    await screen.getByRole('button', { name: 'Show', exact: true }).click()
    await expect.element(region).toMatchTextContent(secret)

    await summary(screen).click()
    await expect
      .element(summary(screen))
      .toHaveAttribute('aria-expanded', 'false')
    await summary(screen).click()
    await expect.element(region).not.toMatchTextContent('rv1.')
    await expect
      .element(screen.getByRole('button', { name: 'Show', exact: true }))
      .toBeVisible()
  })
})

// A write on one facet re-reads the profile. The page that asked for it stays
// mounted through that read: the facets it is not showing hold the operator's
// unsaved work, and a skeleton in their place would discard it (docs/UI.md,
// layout stability).
describe('profile re-read after a write', () => {
  const renderWorkspace = (realMenu = false) =>
    render(ProfileView, {
      props: { profileId: 'profile-1' },
      global: {
        stubs: {
          RvMenu: !realMenu,
          RvInfoTip: true,
          NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
        },
      },
    })

  // Leaving a format without a connection is the «None» choice of its own
  // connection field.
  const unbind = async (
    screen: Awaited<ReturnType<typeof renderWorkspace>>,
  ): Promise<void> => {
    await screen
      .getByRole('tabpanel', { name: 'Publishing' })
      .getByLabelText('Connection for Keenetic')
      .click()
    await screen.getByRole('option', { name: 'None', exact: true }).click()
  }

  const profileReads = (fetchMock: ReturnType<typeof vi.fn>): number =>
    fetchMock.mock.calls.filter(
      ([input]) => String(input) === '/v1/profiles/profile-1',
    ).length

  it('keeps unsaved changes if archiving is cancelled', async () => {
    const { fetchMock } = installFetch()
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const screen = await renderWorkspace(true)
    const name = screen.getByLabelText('Name', { exact: true })
    await name.fill('Unsaved rename')
    await screen
      .getByRole('button', { name: 'Actions for profile Known profile' })
      .click()
    await screen.getByRole('menuitem', { name: 'Archive' }).click()
    expect(confirm).toHaveBeenCalledOnce()
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).endsWith('/archive'),
      ),
    ).toBe(false)
    await expect.element(name).toHaveValue('Unsaved rename')
  })

  it('reports the saved profile separately when refreshing its lists fails', async () => {
    installFetch({ lists: ['music'] })
    const screen = await renderWorkspace()
    await screen.getByLabelText('Name', { exact: true }).fill('Renamed')
    await screen.getByRole('button', { name: 'Save and rebuild' }).click()
    await expect
      .element(screen.getByRole('heading', { name: 'Renamed' }))
      .toBeVisible()
    await expect
      .element(screen.getByText('Changes were not saved'))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByText('Profile saved. Rebuild incomplete.'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Rebuild files' }))
      .toBeVisible()
  })

  it('does not offer to remove a format before checking the routers', async () => {
    const cleanup = Promise.withResolvers<undefined>()
    installFetch({ holdCleanup: cleanup.promise })
    const screen = await renderWorkspace(true)
    await screen.getByRole('tab', { name: 'Publishing' }).click()
    await screen.getByRole('button', { name: 'Actions for Keenetic' }).click()
    await screen.getByRole('menuitem', { name: 'Remove format…' }).click()
    const dialog = screen.getByRole('dialog', {
      name: 'Remove the Keenetic format?',
    })
    await expect
      .element(dialog.getByText('Checking what the format left on routers…'))
      .toBeVisible()
    const remove = dialog.getByRole('button', { name: 'Remove format' })
    await expect
      .element(dialog.getByRole('button', { name: 'Cancel' }))
      .toBeEnabled()
    expect(remove.all()).toHaveLength(0)
    cleanup.resolve(undefined)
    await expect
      .element(dialog.getByText(/Deleting leaves them as they are/))
      .toBeVisible()
    await expect.element(remove).toBeEnabled()
  })

  it.each(['profile', 'catalog'])(
    'resumes first format setup once after retrying the %s',
    async (failure) => {
      const adding = Promise.withResolvers<undefined>()
      const { scenario, fetchMock } = installFetch({
        holdAdd: adding.promise,
        routeStatus: failure === 'profile' ? 503 : 200,
        catalogStatus: failure === 'catalog' ? 503 : 200,
      })
      vi.stubGlobal('useRoute', () => ({ hash: '#setup=singbox&tab=outputs' }))
      const screen = await renderWorkspace()
      const retry = screen.getByRole('button', { name: 'Retry' })
      await expect.element(retry).toBeVisible()
      scenario.routeStatus = 200
      scenario.catalogStatus = 200
      await retry.click()
      await expect
        .poll(
          () =>
            fetchMock.mock.calls.filter(
              ([url]) => url === '/v1/profiles/profile-1/outputs',
            ).length,
        )
        .toBe(1)
      await expect
        .element(screen.getByText(/Building the rules for sing-box/))
        .toBeVisible()
      adding.resolve(undefined)
    },
  )

  it('names the format being added manually', async () => {
    const adding = Promise.withResolvers<undefined>()
    installFetch({ holdAdd: adding.promise })
    const screen = await renderWorkspace()
    await screen.getByRole('tab', { name: 'Publishing' }).click()
    await screen
      .getByRole('tabpanel', { name: 'Publishing' })
      .getByRole('button', { name: 'Add a format' })
      .click()
    await screen.getByRole('option', { name: /sing-box/ }).click()
    await expect
      .element(screen.getByText('Preparing the format…'))
      .toBeVisible()
    expect(
      screen.getByText(/Building the rules for sing-box/).all(),
    ).toHaveLength(1)
    adding.resolve(undefined)
    await expect
      .element(screen.getByText('Format added. File not built.'))
      .toBeVisible()
    await expect
      .element(screen.getByText('Changes were not saved'))
      .not.toBeInTheDocument()
  })

  it('keeps the send sheet through Back and page navigation until applying finishes', async () => {
    const refresh = Promise.withResolvers<undefined>()
    const { fetchMock } = installFetch({
      boundDevice: true,
      holdRefresh: refresh.promise,
    })
    const host = defineComponent({
      setup: () => () =>
        h(
          ProfileView,
          { profileId: 'profile-1' },
          {
            send: ({ busy }: { busy: (value: boolean) => void }) => [
              h('button', { onClick: () => busy(true) }, 'Begin apply'),
              h('button', { onClick: () => busy(false) }, 'Finish apply'),
            ],
          },
        ),
    })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/profile', component: host },
        { path: '/', component: defineComponent({ render: () => h('div') }) },
      ],
    })
    vi.stubGlobal('useRouter', () => router)
    vi.stubGlobal('useRoute', readRoute)
    await router.push('/profile')
    const screen = await render(RouterView, {
      global: {
        plugins: [router],
        stubs: {
          ProfileEditor: true,
          OutputsPanel: true,
          RvInfoTip: true,
          NuxtLink: true,
        },
      },
    })
    await expect
      .element(screen.getByRole('heading', { name: 'Known profile' }))
      .toBeVisible()
    const send = '/profile#send=output-1'
    const actions = screen.getByRole('button', {
      name: 'Actions for profile Known profile',
    })
    await actions.click()
    await screen.getByRole('menuitem', { name: 'Rebuild files' }).click()
    await expect
      .poll(() =>
        fetchMock.mock.calls.some(
          ([url]) => url === '/v1/profiles/profile-1/refresh',
        ),
      )
      .toBe(true)
    await actions.click()
    await expect
      .element(screen.getByRole('menuitem', { name: 'Send', exact: true }))
      .toHaveAttribute('aria-disabled', 'true')
    await userEvent.keyboard('{Escape}')
    await router.push(send)
    expect(router.currentRoute.value.fullPath).toBe('/profile')
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
    refresh.resolve(undefined)
    await expect.element(screen.getByText('Rebuild incomplete')).toBeVisible()
    await router.push(send)
    await screen.getByRole('button', { name: 'Begin apply' }).click()
    const back = Promise.withResolvers<undefined>()
    const stop = router.afterEach(() => back.resolve(undefined))
    router.back()
    await back.promise
    stop()
    expect(router.currentRoute.value.fullPath).toBe(send)
    await router.push('/')
    expect(router.currentRoute.value.fullPath).toBe(send)
    await screen.getByRole('button', { name: 'Finish apply' }).click()
    await router.push('/profile')
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
    await router.push('/')
    expect(router.currentRoute.value.fullPath).toBe('/')
  })

  it('keeps an unsaved rename on Contents while a device change on Publishing re-reads the profile', async () => {
    const { fetchMock, scenario } = installFetch({ boundDevice: true })
    const screen = await renderWorkspace()
    const name = screen.getByLabelText('Name', { exact: true })
    await expect.element(name).toHaveValue('Known profile')
    await name.fill('Unsaved rename')

    await screen.getByRole('tab', { name: 'Publishing' }).click()
    const publishing = screen.getByRole('tabpanel', { name: 'Publishing' })
    const reread = Promise.withResolvers<undefined>()
    scenario.holdRoute = reread.promise
    await unbind(screen)

    await expect.poll(() => profileReads(fetchMock)).toBe(2)
    await expect
      .element(screen.getByRole('status', { name: LOADING }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('tab', { name: 'Publishing' }))
      .toHaveAttribute('aria-selected', 'true')

    reread.resolve(undefined)
    await expect
      .element(publishing.getByText('Home router'))
      .not.toBeInTheDocument()

    await screen.getByRole('tab', { name: 'Contents' }).click()
    await expect.element(name).toHaveValue('Unsaved rename')
    await expect
      .element(screen.getByRole('button', { name: 'Discard changes' }))
      .toBeVisible()
  })

  it('keeps the loaded profile and offers a retry when the re-read fails', async () => {
    const { fetchMock, scenario } = installFetch({ boundDevice: true })
    const screen = await renderWorkspace()
    await screen.getByRole('tab', { name: 'Publishing' }).click()
    const publishing = screen.getByRole('tabpanel', { name: 'Publishing' })

    scenario.routeStatus = 503
    await unbind(screen)

    await expect
      .element(screen.getByText('The page was not updated'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('heading', { level: 1 }))
      .toMatchTextContent('Known profile')
    await expect.element(publishing).toBeVisible()
    await expect
      .element(screen.getByText('Profiles are unavailable'))
      .not.toBeInTheDocument()

    scenario.routeStatus = 200
    await screen.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect
      .element(screen.getByText('The page was not updated'))
      .not.toBeInTheDocument()
    expect(profileReads(fetchMock)).toBe(3)
  })
})
