import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'

import SendPanel from '@/features/send-artifact/ui/SendPanel.vue'
import { useLocale } from '@/shared/i18n/useLocale'

const json = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), { status })

const outcome = (
  attemptID: string,
  status: 'succeeded' | 'outcome_unknown' | 'failed',
) => ({
  attempt_id: attemptID,
  artifact_id: 'artifact',
  status,
  result: {
    applied: status === 'succeeded',
    rolled_back: false,
    device: {},
    events: [],
  },
})

const scenario = (
  stored = true,
  status: 'succeeded' | 'outcome_unknown' | 'failed' = 'succeeded',
) => {
  const selected = {
    id: 'd'.repeat(32),
    target_id: 'keenetic',
    target_title: 'Keenetic',
    name: 'Home router',
    address: 'http://10.255.0.1',
    account: 'home-admin',
    interface: 'Wireguard0',
    // A saved password is its own fact, apart from automatic delivery.
    auto_deliver: false,
    credential_stored: stored,
    deployable: true,
  }
  const alternate = {
    ...selected,
    id: 'c'.repeat(32),
    name: 'Office router',
    address: 'http://10.255.0.2',
    account: 'office-admin',
    interface: 'Wireguard1',
    auto_deliver: true,
    credential_stored: false,
  }
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const path = String(input)
    if (path === '/v1/devices') {
      return json({
        devices: [
          alternate,
          selected,
          {
            ...selected,
            id: 'b'.repeat(32),
            name: 'Wrong format',
            target_id: 'singbox',
          },
          {
            ...selected,
            id: 'a'.repeat(32),
            name: 'No adapter',
            deployable: false,
          },
        ],
        secret_store_available: true,
      })
    }
    if (path === '/v1/deployments/targets') {
      return json({
        targets: [
          {
            target_id: 'keenetic',
            title: 'Keenetic',
            deployer_id: 'keenetic-route-bat',
            requirements: {
              address_label: 'Address',
              address_example: 'http://10.255.0.1',
              needs_credential: true,
              supports_token: true,
              needs_interface: true,
              interface_label: 'Interface',
            },
          },
        ],
      })
    }
    if (path.endsWith('/credential'))
      return json({
        device: { id: path.split('/')[3], credential_stored: true },
      })
    if (path.startsWith('/v1/deployment-attempts/'))
      return json(
        outcome(path.slice('/v1/deployment-attempts/'.length), status),
      )
    if (path === '/v1/artifacts/artifact/deploy') {
      const body = JSON.parse(String(init?.body)) as {
        confirm: boolean
        attempt_id?: string
      }
      return body.confirm
        ? json(outcome(body.attempt_id ?? '', status))
        : json({
            plan: {
              artifact_id: 'artifact',
              artifact_hash: 'f'.repeat(64),
              target_id: 'keenetic',
              title: 'Keenetic',
              deployer_id: 'keenetic-route-bat',
              size_bytes: 10,
            },
          })
    }
    throw new Error(`unexpected request ${path}`)
  })
  const props = {
    artifactId: 'artifact',
    breadcrumbs: [],
    groupPrefix: '',
    heading: 'Send · Keenetic',
    targetId: 'keenetic',
    target: null,
    preferredDeviceId: selected.id,
  }
  return { selected, alternate, fetchMock, props }
}

const links = {
  global: {
    stubs: {
      NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
    },
  },
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
})

// Opens the panel on the bound connection, whose password is saved or not,
// and checks what both cases share before any preview.
const openBound = async (language: 'en' | 'ru', stored: boolean) => {
  const { setLocale, t } = useLocale()
  setLocale(language)
  const { selected, fetchMock, props } = scenario(stored)
  vi.stubGlobal('fetch', fetchMock)
  const screen = await render(SendPanel, { props, ...links })
  await expect
    .element(screen.getByRole('combobox', { name: t('send.connection.label') }))
    .toHaveTextContent(selected.name)
  await expect
    .element(
      screen.getByRole('textbox', { name: t('deploy.field.account.keenetic') }),
    )
    .not.toBeInTheDocument()
  const review = screen.getByRole('button', {
    name: t('send.review'),
    exact: true,
  })
  await expect.element(review).toBeEnabled()
  return {
    fetchMock,
    password: screen.getByLabelText(t('deploy.field.password.keenetic')),
    review,
    screen,
    selected,
    t,
  }
}

// Previews and applies, then returns the two deploy bodies after checking
// that nothing was saved and the password stayed out of session storage.
const applyAndRead = async (
  opened: Awaited<ReturnType<typeof openBound>>,
  credential: string,
) => {
  const { fetchMock, review, screen, t } = opened
  await review.click()
  await screen
    .getByRole('button', { name: t('send.apply'), exact: true })
    .click()
  await expect
    .element(screen.getByText(t('send.applied'), { exact: true }))
    .toBeVisible()
  // Sending never saves a password nobody asked to keep.
  expect(
    fetchMock.mock.calls.filter(([input]) =>
      /\/(auto-delivery|credential|device)$/.test(String(input)),
    ),
  ).toHaveLength(0)
  expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(credential)
  return fetchMock.mock.calls
    .filter(([input]) => String(input).endsWith('/deploy'))
    .map(
      ([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>,
    )
}

const destination = (selected: ReturnType<typeof scenario>['selected']) => ({
  device: selected.address,
  username: selected.account,
  interface: selected.interface,
})

const expectedPreview = (
  selected: ReturnType<typeof scenario>['selected'],
  password: string,
) => ({
  device_id: selected.id,
  expected_connection: destination(selected),
  password,
  confirm: false,
})

const confirmed = (preview: Record<string, unknown>) => ({
  ...preview,
  confirm: true,
  attempt_id: expect.stringMatching(/^[a-f0-9]{32}$/),
})

it.each(['en', 'ru'] as const)(
  'sends with the saved password and asks for none (%s)',
  async (language) => {
    const opened = await openBound(language, true)
    const { password, screen, selected, t } = opened
    await expect
      .element(screen.getByText(t('devices.credential.saved'), { exact: true }))
      .toBeVisible()
    await expect
      .element(
        screen.getByRole('button', { name: t('send.password.override') }),
      )
      .toBeVisible()
    await expect.element(password).not.toBeInTheDocument()

    const requests = await applyAndRead(opened, 'unused')

    expect(requests).toEqual([
      expectedPreview(selected, ''),
      confirmed(expectedPreview(selected, '')),
    ])
  },
)

it.each(['en', 'ru'] as const)(
  'asks for the password of a connection without one and names it when empty (%s)',
  async (language) => {
    const credential = crypto.randomUUID()
    const opened = await openBound(language, false)
    const { fetchMock, password, review, screen, selected, t } = opened
    await expect.element(password).toHaveValue('')
    await expect
      .element(screen.getByText(t('devices.credential.saved'), { exact: true }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('switch', { name: t('send.password.save') }))
      .not.toBeChecked()
    // An empty password is named beside its field when the preview is asked
    // for, and nothing is sent.
    await review.click()
    await expect
      .element(screen.getByText(t('send.field.required')))
      .toBeVisible()
    await expect.element(password).toHaveFocus()
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).endsWith('/deploy')),
    ).toBe(false)
    await password.fill(credential)

    const requests = await applyAndRead(opened, credential)

    await expect.element(password).toHaveValue('')
    expect(requests).toEqual([
      expectedPreview(selected, credential),
      confirmed(expectedPreview(selected, credential)),
    ])
  },
)

it('keeps a typed password in the connection only when asked, once the send succeeded', async () => {
  const { setLocale, t } = useLocale()
  setLocale('en')
  const credential = crypto.randomUUID()
  const { selected, fetchMock, props } = scenario(false)
  vi.stubGlobal('fetch', fetchMock)
  const screen = await render(SendPanel, { props, ...links })
  const keep = screen.getByRole('switch', { name: t('send.password.save') })
  await expect
    .element(screen.getByText(t('send.password.save.consequence')))
    .toBeVisible()
  await screen
    .getByLabelText(t('deploy.field.password.keenetic'))
    .fill(credential)
  await keep.click()
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()
  const apply = screen.getByRole('button', {
    name: t('send.apply'),
    exact: true,
  })
  await expect.element(apply).toBeVisible()
  // A review of a router does not contact the device, so it proves nothing
  // about the password: nothing is stored until a send has worked with it.
  const saved = () =>
    fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith('/credential'),
    )
  expect(saved()).toHaveLength(0)

  await apply.click()
  await expect
    .element(screen.getByText(t('devices.credential.saved'), { exact: true }))
    .toBeVisible()
  expect(saved().map(([input]) => String(input))).toEqual([
    `/v1/devices/${selected.id}/credential`,
  ])
  expect(JSON.parse(String(saved()[0]?.[1]?.body))).toEqual({
    credential,
    expected_connection: destination(selected),
  })
})

it('reports a confirmed delivery failure to the profile only after apply', async () => {
  const { setLocale, t } = useLocale()
  setLocale('en')
  const { props, fetchMock } = scenario(true, 'failed')
  vi.stubGlobal('fetch', fetchMock)
  const failed = vi.fn()
  const applied = vi.fn()
  const screen = await render(SendPanel, {
    props: { ...props, onDeliveryFailed: failed, onApplied: applied },
    ...links,
  })
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()
  const apply = screen.getByRole('button', {
    name: t('send.apply'),
    exact: true,
  })
  await expect.element(apply).toBeVisible()
  expect(failed).not.toHaveBeenCalled()
  await apply.click()
  await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1))
  expect(applied).not.toHaveBeenCalled()
})

it('does not keep a password whose send failed', async () => {
  const { setLocale, t } = useLocale()
  setLocale('en')
  const { fetchMock, props } = scenario(false, 'outcome_unknown')
  vi.stubGlobal('fetch', fetchMock)
  const screen = await render(SendPanel, { props, ...links })
  await screen
    .getByLabelText(t('deploy.field.password.keenetic'))
    .fill(crypto.randomUUID())
  await screen.getByRole('switch', { name: t('send.password.save') }).click()
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()
  await screen
    .getByRole('button', { name: t('send.apply'), exact: true })
    .click()
  await expect
    .element(screen.getByText(t('send.outcomeUnknown.title')))
    .toBeVisible()
  expect(
    fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith('/credential'),
    ),
  ).toHaveLength(0)
})

it('says the saved password was not accepted and takes a new one in its place', async () => {
  const { setLocale, t } = useLocale()
  setLocale('en')
  const credential = crypto.randomUUID()
  const { selected, fetchMock, props } = scenario(true)
  let refusals = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        password?: string
      }
      if (String(input).endsWith('/deploy') && body.password === '') {
        refusals += 1
        return json({ error: 'device_auth_rejected', field: 'credential' }, 422)
      }
      return fetchMock(input, init)
    }),
  )
  const screen = await render(SendPanel, { props, ...links })
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()

  await expect
    .element(screen.getByText(t('send.password.rejected')))
    .toBeVisible()
  await expect
    .element(screen.getByText(t('error.connection_invalid')))
    .not.toBeInTheDocument()
  expect(refusals).toBe(1)

  // The way out is in the notice itself: one place to press, not two.
  const another = screen.getByRole('button', {
    name: t('send.password.override'),
  })
  await another.click()
  const password = screen.getByLabelText(t('deploy.field.password.keenetic'))
  await expect.element(password).toHaveFocus()
  await password.fill(credential)
  await screen.getByRole('switch', { name: t('send.password.replace') }).click()
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()
  await screen
    .getByRole('button', { name: t('send.apply'), exact: true })
    .click()
  await expect.element(screen.getByText(t('send.applied'))).toBeVisible()
  const saves = fetchMock.mock.calls.filter(([input]) =>
    String(input).endsWith('/credential'),
  )
  expect(saves.map(([input]) => String(input))).toEqual([
    `/v1/devices/${selected.id}/credential`,
  ])
  expect(JSON.parse(String(saves[0]?.[1]?.body))).toEqual({
    credential,
    expected_connection: destination(selected),
  })
})

it.each(['changed', 'removed'])(
  'refreshes a %s connection without blaming its password or selecting a different router',
  async (change) => {
    const { setLocale, t } = useLocale()
    setLocale('en')
    const { selected, alternate, fetchMock, props } = scenario(true)
    const updated = {
      ...selected,
      address: 'http://10.255.0.3',
      credential_stored: false,
    }
    let refused = false
    vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
      if (!refused && String(input).endsWith('/deploy')) {
        refused = true
        return json({ error: 'connection_invalid' }, 400)
      }
      if (refused && input === '/v1/devices')
        return json({
          devices: change === 'removed' ? [alternate] : [alternate, updated],
          secret_store_available: true,
        })
      return fetchMock(input, init)
    })
    const screen = await render(SendPanel, { props, ...links })
    const connection = screen.getByRole('combobox', {
      name: t('send.connection.label'),
    })
    const review = screen.getByRole('button', {
      name: t('send.review'),
      exact: true,
    })
    await expect.element(connection).toHaveTextContent(selected.name)
    await review.click()
    await expect
      .element(screen.getByText(t('error.connection_invalid')))
      .toBeVisible()
    await expect
      .element(screen.getByText(t('send.password.rejected')))
      .not.toBeInTheDocument()
    await screen
      .getByRole('button', { name: t('send.connection.refresh') })
      .click()
    await expect
      .element(screen.getByText(t('error.connection_invalid')))
      .not.toBeInTheDocument()
    const removed = change === 'removed'
    await expect
      .element(connection)
      .toHaveTextContent(removed ? t('send.connection.manual') : selected.name)
    await expect
      .poll(
        () =>
          screen.getByText(t('send.connection.unavailable')).query() !== null,
      )
      .toBe(removed)
    if (removed) return
    const secret = crypto.randomUUID()
    await screen
      .getByLabelText(t('deploy.field.password.keenetic'))
      .fill(secret)
    await review.click()
    await expect
      .element(screen.getByText(updated.address, { exact: true }))
      .toBeVisible()
    const writes = fetchMock.mock.calls.filter(([path]) =>
      String(path).endsWith('/deploy'),
    )
    expect(
      writes.map(([, init]) => JSON.parse(String(init?.body)) as unknown),
    ).toEqual([expectedPreview(updated, secret)])
  },
)

it('keeps the plain refusal for a password typed for this send', async () => {
  const { setLocale, t } = useLocale()
  setLocale('en')
  const { fetchMock, props } = scenario(true)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) =>
      String(input).endsWith('/deploy')
        ? json({ error: 'connection_invalid', attempt_started: false }, 400)
        : fetchMock(input, init),
    ),
  )
  const screen = await render(SendPanel, { props, ...links })
  await screen
    .getByRole('button', { name: t('send.password.override') })
    .click()
  await screen
    .getByLabelText(t('deploy.field.password.keenetic'))
    .fill(crypto.randomUUID())
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()

  await expect
    .element(screen.getByText(t('error.connection_invalid')))
    .toBeVisible()
  await expect
    .element(screen.getByText(t('send.password.rejected')))
    .not.toBeInTheDocument()
})

it('takes another password for one send without saving it', async () => {
  const { setLocale, t } = useLocale()
  setLocale('en')
  const credential = crypto.randomUUID()
  const { fetchMock, props } = scenario(true)
  vi.stubGlobal('fetch', fetchMock)
  const screen = await render(SendPanel, { props, ...links })
  await screen
    .getByRole('button', { name: t('send.password.override') })
    .click()
  const password = screen.getByLabelText(t('deploy.field.password.keenetic'))
  await expect.element(password).toHaveFocus()
  await password.fill(credential)
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()
  await expect
    .element(screen.getByRole('button', { name: t('send.apply'), exact: true }))
    .toBeVisible()
  const preview = fetchMock.mock.calls.find(([input]) =>
    String(input).endsWith('/deploy'),
  )
  expect(JSON.parse(String(preview?.[1]?.body))).toMatchObject({
    password: credential,
  })
  expect(
    fetchMock.mock.calls.some(([input]) =>
      String(input).endsWith('/credential'),
    ),
  ).toBe(false)
  await screen
    .getByRole('button', { name: t('send.apply'), exact: true })
    .click()
  await expect
    .element(screen.getByText(t('send.applied'), { exact: true }))
    .toBeVisible()
  await expect.element(password).not.toBeInTheDocument()
  await expect
    .element(screen.getByRole('button', { name: t('send.password.override') }))
    .toBeVisible()
  expect(
    fetchMock.mock.calls.some(([input]) =>
      String(input).endsWith('/credential'),
    ),
  ).toBe(false)
})

it('discards a saved-access preview before the first character of a replacement', async () => {
  const { screen, t } = await openBound('en', true)
  const apply = screen.getByRole('button', {
    name: t('send.apply'),
    exact: true,
  })
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()
  await expect.element(apply).toBeVisible()
  await screen
    .getByRole('button', { name: t('send.password.override') })
    .click()
  await expect.element(apply).not.toBeInTheDocument()
  await expect
    .element(screen.getByLabelText(t('deploy.field.password.keenetic')))
    .toHaveFocus()
})

it('can abandon a one-time token and use the saved password without reselecting the connection', async () => {
  const opened = await openBound('en', true)
  const { screen, t } = opened
  await screen
    .getByRole('button', { name: t('send.password.override') })
    .click()
  await screen.getByRole('switch', { name: t('auth.token.use') }).click()
  const token = screen.getByLabelText(t('auth.token.label'))
  await token.fill('temporary')
  await screen.getByRole('switch', { name: t('auth.token.save') }).click()
  await screen.getByRole('button', { name: 'Use saved password' }).click()
  await expect.element(token).not.toBeInTheDocument()
  const calls = await applyAndRead(opened, 'temporary')
  expect(calls).toHaveLength(2)
  for (const call of calls) {
    expect(call.password).toBe('')
    expect(call).not.toHaveProperty('token')
  }
})

it('offers only compatible connections and discards the prior preview and password on selection', async () => {
  const { t } = useLocale()
  const credential = crypto.randomUUID()
  const { alternate, fetchMock, props } = scenario()
  vi.stubGlobal('fetch', fetchMock)
  const screen = await render(SendPanel, { props, ...links })
  await screen
    .getByRole('button', { name: t('send.password.override') })
    .click()
  await screen
    .getByLabelText(t('deploy.field.password.keenetic'))
    .fill(credential)
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()
  await expect
    .element(screen.getByRole('button', { name: t('send.apply'), exact: true }))
    .toBeVisible()
  const connection = screen.getByRole('combobox', {
    name: t('send.connection.label'),
  })
  await connection.click()
  await expect
    .element(screen.getByRole('option', { name: /Wrong format/ }))
    .not.toBeInTheDocument()
  await expect
    .element(screen.getByRole('option', { name: /No adapter/ }))
    .not.toBeInTheDocument()
  await screen.getByRole('option', { name: /^Office router/ }).click()
  await expect.element(connection).toHaveTextContent(alternate.name)
  await expect
    .element(screen.getByLabelText(t('deploy.field.password.keenetic')))
    .toHaveValue('')
  await expect
    .element(screen.getByRole('button', { name: t('send.apply'), exact: true }))
    .not.toBeInTheDocument()
  // A missing password never makes the preview unavailable.
  await expect
    .element(
      screen.getByRole('button', { name: t('send.review'), exact: true }),
    )
    .toBeEnabled()
  await connection.click()
  await screen
    .getByRole('option', { name: t('send.connection.manual'), exact: true })
    .click()
  await expect
    .element(
      screen.getByRole('textbox', { name: t('deploy.field.account.keenetic') }),
    )
    .toBeVisible()
  expect(
    fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/deploy')),
  ).toHaveLength(1)
})

it('keeps manual entry usable when the saved registry cannot be loaded', async () => {
  const { t } = useLocale()
  const credential = crypto.randomUUID()
  const { fetchMock, props } = scenario()
  const healthyFetch = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation(async (input, init) =>
    String(input) === '/v1/devices'
      ? json({ error: 'unavailable' }, 503)
      : healthyFetch(input, init),
  )
  vi.stubGlobal('fetch', fetchMock)
  const screen = await render(SendPanel, { props, ...links })
  await expect
    .element(screen.getByText(t('send.connection.failed')))
    .toBeVisible()
  await screen
    .getByRole('textbox', { name: t('deploy.field.address.keenetic') })
    .fill('http://10.255.0.8')
  await screen
    .getByRole('textbox', { name: t('deploy.field.account.keenetic') })
    .fill('manual-admin')
  await screen
    .getByLabelText(t('deploy.field.password.keenetic'))
    .fill(credential)
  await screen
    .getByRole('textbox', { name: t('deploy.field.interface.keenetic') })
    .fill('Wireguard8')
  await screen
    .getByRole('button', { name: t('send.review'), exact: true })
    .click()
  await expect
    .element(screen.getByRole('button', { name: t('send.apply'), exact: true }))
    .toBeVisible()
  const request = fetchMock.mock.calls.find(([input]) =>
    String(input).endsWith('/deploy'),
  )
  expect(JSON.parse(String(request?.[1]?.body))).toEqual({
    device: 'http://10.255.0.8',
    username: 'manual-admin',
    password: credential,
    interface: 'Wireguard8',
    confirm: false,
  })
})

it.each(['succeeded', 'outcome_unknown'] as const)(
  'names the actual recipient of a %s delivery after the selection changes and the page reloads',
  async (status) => {
    const { setLocale, t } = useLocale()
    setLocale('en')
    const credential = crypto.randomUUID()
    const { selected, alternate, fetchMock, props } = scenario(true, status)
    vi.stubGlobal('fetch', fetchMock)
    const screen = await render(SendPanel, { props, ...links })
    const connection = screen.getByRole('combobox', {
      name: t('send.connection.label'),
    })
    await connection.click()
    await screen.getByRole('option', { name: /^Office router/ }).click()
    await screen
      .getByLabelText(t('deploy.field.password.keenetic'))
      .fill(credential)
    await screen
      .getByRole('button', { name: t('send.review'), exact: true })
      .click()
    await screen
      .getByRole('button', { name: t('send.apply'), exact: true })
      .click()
    const delivery = screen.getByRole('region', {
      name: t('send.attempt.title'),
    })
    // While the attempt went where the form still points, the choice above
    // already names it.
    await expect.element(delivery).toBeVisible()
    await expect
      .element(delivery.getByText(alternate.address, { exact: true }))
      .not.toBeInTheDocument()

    await connection.click()
    await screen.getByRole('option', { name: /^Home router/ }).click()
    await expect.element(connection).toHaveTextContent(selected.name)
    await expect
      .element(delivery.getByText(alternate.address, { exact: true }))
      .toBeVisible()
    await expect
      .element(delivery.getByText(selected.address, { exact: true }))
      .not.toBeInTheDocument()
    expect(
      screen
        .getByRole('button', { name: t('send.review'), exact: true })
        .element(),
    ).toHaveProperty('disabled', status === 'outcome_unknown')
    if (status === 'outcome_unknown') {
      await delivery
        .getByRole('button', {
          name: t('send.outcomeUnknown.check'),
          exact: true,
        })
        .click()
    }
    await expect
      .element(
        delivery.getByText(
          t(
            status === 'outcome_unknown'
              ? 'send.outcomeUnknown.title'
              : 'send.applied',
          ),
          { exact: true },
        ),
      )
      .toBeVisible()
    await screen.unmount()

    const reloaded = await render(SendPanel, { props, ...links })
    await expect
      .element(
        reloaded.getByRole('combobox', { name: t('send.connection.label') }),
      )
      .toHaveTextContent(selected.name)
    const recovered = reloaded.getByRole('region', {
      name: t('send.attempt.title'),
    })
    await expect
      .element(recovered.getByText(alternate.address, { exact: true }))
      .toBeVisible()
    await expect
      .element(recovered.getByText(alternate.account, { exact: true }))
      .toBeVisible()
    await expect
      .element(recovered.getByText(alternate.interface, { exact: true }))
      .toBeVisible()
    await expect
      .element(recovered.getByText(selected.address, { exact: true }))
      .not.toBeInTheDocument()
    await expect
      .element(
        recovered.getByText(
          t(
            status === 'succeeded'
              ? 'send.applied'
              : 'send.outcomeUnknown.title',
          ),
          { exact: true },
        ),
      )
      .toBeVisible()
    // The connection chosen now holds a saved password, so none is asked for.
    await expect
      .element(reloaded.getByLabelText(t('deploy.field.password.keenetic')))
      .not.toBeInTheDocument()
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(
      credential,
    )
    const writes = fetchMock.mock.calls.filter(
      ([input, init]) =>
        String(input).endsWith('/deploy') &&
        (JSON.parse(String(init?.body)) as { confirm: boolean }).confirm,
    )
    expect(writes).toHaveLength(1)
    const applied = JSON.parse(String(writes[0]?.[1]?.body)) as Record<
      string,
      unknown
    >
    expect(applied.password).toBe(credential)
    expect(
      JSON.parse(
        window.sessionStorage.getItem('rv.deploy.recipient.artifact') ?? 'null',
      ),
    ).toEqual({
      attemptID: applied.attempt_id,
      device: alternate.address,
      username: alternate.account,
      interfaceName: alternate.interface,
    })
  },
)

it.each(['en', 'ru'] as const)(
  'labels a legacy result without attributing it to the selected connection in %s',
  async (language) => {
    const { setLocale, t } = useLocale()
    setLocale(language)
    const { selected, fetchMock, props } = scenario()
    window.sessionStorage.setItem('rv.deploy.attempt.artifact', 'e'.repeat(32))
    vi.stubGlobal('fetch', fetchMock)
    const screen = await render(SendPanel, { props, ...links })
    const delivery = screen.getByRole('region', {
      name: t('send.attempt.title'),
    })
    await expect
      .element(delivery.getByText(t('send.applied'), { exact: true }))
      .toBeVisible()
    await expect
      .element(delivery.getByText(t('send.attempt.recipientUnknown')))
      .toBeVisible()
    await expect
      .element(delivery.getByText(selected.address, { exact: true }))
      .not.toBeInTheDocument()
    await expect
      .element(
        screen.getByRole('combobox', { name: t('send.connection.label') }),
      )
      .toHaveTextContent(selected.name)
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).endsWith('/deploy')),
    ).toBe(false)
  },
)

it.each(['en', 'ru'] as const)(
  'sends an issued token without a password in %s',
  async (language) => {
    const { setLocale, t } = useLocale()
    setLocale(language)
    const { fetchMock, props } = scenario(false)
    vi.stubGlobal('fetch', fetchMock)
    const screen = await render(SendPanel, { props, ...links })
    const password = screen.getByLabelText(t('deploy.field.password.keenetic'))
    await password.fill('old-draft')
    await screen.getByRole('switch', { name: t('auth.token.use') }).click()
    const field = screen.getByLabelText(t('auth.token.label'))
    await expect.element(field).toHaveValue('')
    const token = crypto.randomUUID()
    await field.fill(token)
    await screen
      .getByRole('button', { name: t('send.review'), exact: true })
      .click()
    await expect
      .element(
        screen.getByRole('button', { name: t('send.apply'), exact: true }),
      )
      .toBeVisible()
    const calls = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith('/deploy'),
    )
    expect(calls).toHaveLength(1)
    const data = JSON.parse(String(calls[0]?.[1]?.body)) as Record<
      string,
      unknown
    >
    expect(data.token).toBe(token)
    expect(data).not.toHaveProperty('password')
    await screen.getByRole('switch', { name: t('auth.token.use') }).click()
    await expect.element(password).toHaveValue('')
    expect(JSON.stringify(sessionStorage)).not.toContain(token)
  },
)

it.each(['en', 'ru'] as const)(
  'rejects a typed token at the field, then drops the error on a connection change (%s)',
  async (language) => {
    const { t, setLocale } = useLocale()
    setLocale(language)
    const { props, fetchMock } = scenario(false)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) =>
        String(input).endsWith('/deploy')
          ? json({ error: 'device_auth_rejected', attempt_started: false }, 422)
          : fetchMock(input, init),
      ),
    )
    const screen = await render(SendPanel, { props, ...links })
    await screen.getByRole('switch', { name: t('auth.token.use') }).click()
    const token = screen.getByLabelText(t('auth.token.label'))
    await token.fill('refused')
    await screen
      .getByRole('button', { name: t('send.review'), exact: true })
      .click()
    await expect
      .element(screen.getByText(t('auth.token.rejected')))
      .toBeVisible()
    await expect.element(token).toHaveValue('')
    await expect.element(token).toHaveFocus()
    await screen
      .getByRole('combobox', { name: t('send.connection.label') })
      .click()
    await screen.getByRole('option', { name: /^Office router/ }).click()
    await expect
      .element(screen.getByText(t('auth.token.rejected')))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByText(t('send.status.reviewFailed')))
      .not.toBeInTheDocument()
  },
)

it('does not present a remembered login as part of a manual token preview', async () => {
  const { t, screen, review } = await openBound('en', false)
  await screen
    .getByRole('combobox', { name: t('send.connection.label') })
    .click()
  await screen
    .getByRole('option', { name: t('send.connection.manual'), exact: true })
    .click()
  await screen
    .getByLabelText(t('deploy.field.address.keenetic'), { exact: true })
    .fill('https://192.0.2.1')
  await screen
    .getByLabelText(t('deploy.field.account.keenetic'), { exact: true })
    .fill('old-admin')
  await screen
    .getByLabelText(t('deploy.field.interface.keenetic'), { exact: true })
    .fill('Wireguard1')
  await screen.getByRole('switch', { name: t('auth.token.use') }).click()
  await screen.getByLabelText(t('auth.token.label')).fill('one-use-token')
  await review.click()
  const plan = screen.getByRole('region', { name: t('send.plan') })
  await expect.element(plan.getByText('Wireguard1')).toBeVisible()
  await expect.element(plan.getByText('old-admin')).not.toBeInTheDocument()
})

it.each(['bound', 'manual', 'gone'])(
  'invalidates the original plan before registry retry after binding (%s)',
  async (result) => {
    const { setLocale, t } = useLocale()
    setLocale('en')
    const { props, selected, alternate, fetchMock } = scenario()
    const pending = Promise.withResolvers<Response>()
    const onBound = vi.fn()
    let reads = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        if (path !== '/v1/devices') return fetchMock(path, init)
        reads += 1
        if (reads === 2) return pending.promise
        const afterRetry = result === 'gone' ? [] : [selected, alternate]
        return json({
          devices: reads === 1 ? [selected] : afterRetry,
          secret_store_available: true,
        })
      }),
    )
    const host = defineComponent(
      () => () =>
        h(
          SendPanel,
          { ...props, onBound },
          {
            connection: ({ bound }: { bound: (id: string) => void }) =>
              h(
                'button',
                { onClick: () => bound(alternate.id) },
                'Confirm binding',
              ),
          },
        ),
    )
    const screen = await render(host, links)
    const connection = screen.getByRole('combobox', {
      name: t('send.connection.label'),
    })
    const apply = screen.getByRole('button', {
      name: t('send.apply'),
      exact: true,
    })
    await expect.element(connection).toHaveTextContent(selected.name)
    await screen
      .getByRole('button', { name: t('send.review'), exact: true })
      .click()
    await expect.element(apply).toBeVisible()
    await screen.getByRole('button', { name: t('send.connection.add') }).click()
    await screen.getByRole('button', { name: 'Confirm binding' }).click()
    expect(onBound).toHaveBeenCalledWith(alternate.id)
    pending.resolve(json({ error: 'unavailable' }, 503))
    await expect
      .element(screen.getByText(t('send.connection.failed')))
      .toBeVisible()
    await expect.element(apply).not.toBeInTheDocument()
    if (result === 'manual') {
      await connection.click()
      await screen
        .getByRole('option', { name: t('send.connection.manual'), exact: true })
        .click()
    }
    await screen.getByRole('button', { name: t('action.retry') }).click()
    await expect
      .element(screen.getByText(t('send.connection.failed')))
      .not.toBeInTheDocument()
    const manualAddress = screen.getByRole('textbox', {
      name: t('deploy.field.address.keenetic'),
    })
    const expected =
      result === 'manual' ? t('send.connection.manual') : alternate.name
    const recipient =
      result === 'gone' ? manualAddress : connection.getByText(expected)
    await expect.element(recipient).toBeVisible()
    await expect.element(apply).not.toBeInTheDocument()
    expect(reads).toBe(3)
  },
)
