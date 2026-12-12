import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'

import SendConnectionDialog from '@/features/devices/ui/SendConnectionDialog.vue'
import { useLocale } from '@/shared/i18n/useLocale'
import { useNotify } from '@/shared/model/useNotify'

const registry = () =>
  vi.fn(async (path: string, init?: RequestInit) => {
    const data = JSON.parse(String(init?.body)) as {
      credential?: string
      address?: string
    }
    if (path === '/v1/devices' && data.address === 'https://example.org')
      return Response.json(
        { error: 'address_rejected', field: 'address' },
        { status: 422 },
      )
    if (path === '/v1/devices') return Response.json({ device: { id: 'home' } })
    if (path === '/v1/devices/home/credential') {
      if (data.credential === 'refused')
        return Response.json(
          { error: 'device_auth_rejected', field: 'credential' },
          { status: 422 },
        )
      return Response.json({
        device: { id: 'home', credential_stored: true },
        verification: { result: 'unverified', code: 'device_unreachable' },
      })
    }
    if (path === '/v1/devices/home/auto-delivery')
      return Response.json({ device: { id: 'home', auto_deliver: true } })
    if (path === '/v1/outputs/rules/device')
      return Response.json({
        output: {
          id: 'rules',
          list_id: 'profile',
          target_id: 'keenetic',
          device_id: 'home',
        },
      })
    throw new Error('Unexpected request')
  })

const openDialog = async (locale: 'ru' | 'en', storeAvailable = true) => {
  const { t, setLocale } = useLocale()
  setLocale(locale)
  const post = registry()
  vi.stubGlobal('fetch', post)
  const onBound = vi.fn()
  const onBusy = vi.fn()
  const screen = await render(SendConnectionDialog, {
    props: {
      outputId: 'rules',
      targetId: 'keenetic',
      storeAvailable,
      onBound,
      onBusy,
      requirements: {
        addressLabel: 'Address',
        addressExample: 'https://192.0.2.1',
        needsCredential: true,
        needsInterface: true,
        interfaceLabel: 'Interface',
        supportsToken: true,
      },
    },
  })
  const dialog = screen.getByRole('dialog')
  const address = dialog.getByLabelText(t('deploy.field.address.keenetic'), {
    exact: true,
  })
  await dialog
    .getByLabelText(t('devices.field.name'), { exact: true })
    .fill('Home')
  await address.fill('https://192.0.2.1')
  await dialog
    .getByLabelText(t('deploy.field.account.keenetic'), { exact: true })
    .fill('admin')
  await dialog
    .getByLabelText(t('deploy.field.interface.keenetic'), { exact: true })
    .fill('Wireguard0')
  return {
    address,
    dialog,
    t,
    onBound,
    onBusy,
    post,
    submit: dialog.getByRole('button', { name: t('send.connection.bind') }),
    save: dialog.getByRole('switch', { name: t('send.password.save') }),
    automatic: dialog.getByRole('switch', { name: t('devices.auto.switch') }),
    password: dialog.getByLabelText(t('deploy.field.password.keenetic'), {
      exact: true,
    }),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  const { notices, dismiss } = useNotify()
  for (const notice of notices.value) dismiss(notice.id)
})

it('binds without saving a secret or enabling automatic delivery by default', async () => {
  const { submit, save, password, automatic, post, onBound, address } =
    await openDialog('en')
  await expect.element(password).not.toBeInTheDocument()
  await expect.element(automatic).toBeDisabled()
  await expect.element(save).not.toBeChecked()
  await save.click()
  await password.fill('discarded')
  await address.fill('https://192.0.2.2')
  await expect.element(password).toHaveValue('')
  await password.fill('discarded')
  await save.click()
  await expect.element(password).not.toBeInTheDocument()
  await submit.click()
  await expect.poll(() => onBound.mock.calls).toEqual([['home']])
  expect(post.mock.calls.map(([path]) => path)).toEqual([
    '/v1/devices',
    '/v1/outputs/rules/device',
  ])
})

it('explains an address refusal at the field and allows correction without a system vault', async () => {
  const { address, dialog, t, submit, save, onBound } = await openDialog(
    'ru',
    false,
  )
  await expect.element(save).not.toBeInTheDocument()
  await address.fill('https://example.org')
  await submit.click()
  await expect.element(address).toHaveFocus()
  await expect.element(address).toHaveAttribute('aria-invalid', 'true')
  await expect
    .element(dialog.getByText(t('deploy.field.address.keenetic.rejected')))
    .toBeVisible()
  await address.fill('https://192.0.2.1')
  await expect
    .element(dialog.getByText(t('deploy.field.address.keenetic.rejected')))
    .not.toBeInTheDocument()
  await submit.click()
  await expect.poll(() => onBound.mock.calls).toEqual([['home']])
})

it('protects registration and retries just the binding after delivery was enabled', async () => {
  const {
    dialog,
    t,
    submit,
    save,
    password,
    automatic,
    post,
    onBound,
    onBusy,
  } = await openDialog('en')
  const binding = Promise.withResolvers<Response>()
  const send = vi.fn((path: string, init?: RequestInit) =>
    path === '/v1/outputs/rules/device' ? binding.promise : post(path, init),
  )
  vi.stubGlobal('fetch', send)
  await save.click()
  await password.fill('approved')
  await automatic.click()
  await submit.click()
  await expect.poll(() => send.mock.calls.length).toBe(4)
  const protectedWhilePending = onBusy.mock.calls.map(([busy]) => busy)
  binding.resolve(Response.json({ error: 'unavailable' }, { status: 503 }))
  await expect
    .element(dialog.getByText(t('send.connection.partial')))
    .toBeVisible()
  expect(protectedWhilePending).toEqual([true])
  expect(onBusy.mock.calls).toEqual([[true], [false]])
  await expect.element(automatic).toBeChecked()
  await expect.element(automatic).toBeDisabled()
  await expect.element(password).not.toBeInTheDocument()
  vi.stubGlobal('fetch', post)
  await submit.click()
  await expect.poll(() => onBound.mock.calls).toEqual([['home']])
  expect(post.mock.calls.map(([path]) => path)).toEqual([
    '/v1/devices',
    '/v1/devices/home/credential',
    '/v1/devices/home/auto-delivery',
    '/v1/outputs/rules/device',
  ])
  expect(JSON.parse(String(post.mock.calls[2]?.[1]?.body))).toEqual({
    enabled: true,
    expected_connection: {
      device: 'https://192.0.2.1',
      username: 'admin',
      interface: 'Wireguard0',
    },
  })
  expect(onBusy.mock.calls).toEqual([[true], [false], [true], [false]])
})

it.each(['en', 'ru'] as const)(
  'clears a refused token and retries without a second registration (%s)',
  async (locale) => {
    const { dialog, t, save, password, submit, automatic, onBound, post } =
      await openDialog(locale)
    await save.click()
    await password.fill('discarded')
    await dialog.getByRole('switch', { name: t('auth.token.use') }).click()
    const token = dialog.getByLabelText(t('auth.token.label'), { exact: true })
    await expect.element(token).toHaveValue('')
    await token.fill('refused')
    await expect.element(automatic).toBeEnabled()
    await submit.click()
    await expect.element(token).toHaveValue('')
    await expect.element(token).toHaveFocus()
    await expect
      .element(dialog.getByText(t('auth.token.rejected')))
      .toBeVisible()
    await expect
      .element(dialog.getByText(t('send.connection.partial')))
      .toBeVisible()
    await submit.click()
    expect(post.mock.calls).toHaveLength(2)
    await token.fill('replacement')
    await submit.click()
    await expect.poll(() => onBound.mock.calls).toEqual([['home']])
    expect(post.mock.calls.map(([path]) => path)).toEqual([
      '/v1/devices',
      '/v1/devices/home/credential',
      '/v1/devices/home/credential',
      '/v1/outputs/rules/device',
    ])
    expect(JSON.parse(String(post.mock.calls[2]?.[1]?.body))).toEqual({
      credential: 'replacement',
      expected_connection: {
        device: 'https://192.0.2.1',
        username: 'admin',
        interface: 'Wireguard0',
      },
      credential_kind: 'token',
    })
    expect(useNotify().notices.value.map((n) => n.title)).toContain(
      t('auth.token.unverified'),
    )
  },
)
