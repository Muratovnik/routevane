import { expect } from '@playwright/test'
import { copyFor } from './support/copy'
import { routeFakeDevices, routerDevice } from './support/fakeDevices'
import { test } from './support/served-product'

test.use({ productData: 'keenetic-token' })

for (const locale of ['en', 'ru'] as const) {
  test.describe(`issued Keenetic token (${locale})`, () => {
    test.use({ locale })

    test('clears a refused credential and replaces it on an explicit retry', async ({
      page,
      origin,
    }, testInfo) => {
      const copy = copyFor(locale)
      const registry = await routeFakeDevices(page, [routerDevice()])
      await page.route(
        '**/v1/devices/fake-router/credential',
        (route) =>
          route.fulfill({
            status: 422,
            json: { error: 'device_auth_rejected', field: 'credential' },
          }),
        { times: 1 },
      )
      await page.setViewportSize(
        locale === 'ru'
          ? { width: 390, height: 844 }
          : { width: 1280, height: 640 },
      )
      await page.goto(origin + '/connections')
      const method = page.getByRole('region', {
        name: copy('auth.heading'),
        exact: true,
      })
      await method.getByRole('switch', { name: copy('auth.token.use') }).click()
      const field = method.getByLabel(copy('auth.token.label'), { exact: true })
      const save = method.getByRole('button', { name: copy('auth.token.save') })
      await expect(field).toHaveAttribute('type', 'password')
      await field.fill('test-revoked')
      await save.click()
      await expect(field).toHaveValue('')
      await expect(field).toBeFocused()
      await expect(method.getByText(copy('auth.token.rejected'))).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('refused.png') })
      await field.fill('test-reissued')
      await save.click()
      await expect(method.getByText(copy('auth.token.saved'))).toBeVisible()
      expect(registry.writes).toEqual([
        {
          path: 'fake-router/credential',
          body: {
            credential: 'test-reissued',
            credential_kind: 'token',
            expected_connection: {
              device: 'http://10.255.0.1',
              username: 'admin',
              interface: 'Wireguard0',
            },
          },
        },
      ])
      await page.reload()
      await expect(method.getByText(copy('auth.token.saved'))).toBeVisible()
      await expect(field).toHaveCount(0)
    })
  })
}
