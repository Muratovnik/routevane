import { expect } from '@playwright/test'

import { copyFor } from './support/copy'
import { openFormats } from './support/flows'
import { deliveryField } from './support/queries'
import { test } from './support/served-product'

test.use({ productCatalog: 'catalog', productData: 'create-capacity' })

for (const language of ['ru', 'en'] as const) {
  test.describe(language, () => {
    test.use({
      locale: language === 'ru' ? 'ru-RU' : 'en-US',
      viewport: { width: 320, height: 800 },
    })

    test('a DNS size warning fits the open choice and still permits keyboard selection', async ({
      origin,
      page,
    }) => {
      const copy = copyFor(language)
      const headers = { Origin: origin, 'X-Routevane-Request': '1' }
      // Well within the rule limit but too long when rendered as DNS lines.
      const domains = Array.from(
        { length: 1024 },
        (_, i) =>
          'site-' +
          String(i).padStart(4, '0') +
          '.' +
          ('a'.repeat(63) + '.').repeat(3) +
          'example',
      )
      const result = await page.request.post(origin + '/v1/lists', {
        headers,
        data: { title: 'Long domains ' + language, domains },
      })
      expect(result.ok()).toBe(true)
      const { list } = (await result.json()) as { list: { id: string } }
      const refresh = await page.request.post(
        origin + '/v1/lists/' + list.id + '/refresh',
        { headers, data: {} },
      )
      expect(refresh.ok()).toBe(true)
      await page.goto(origin + '/profiles/new#list=' + list.id)
      const choices = await openFormats(page, copy)
      const dns = choices.getByRole('option', { name: /DNS.*FQDN/ })
      await expect(dns).toContainText(copy('create.forecast.overflow'))
      await expect(dns).toContainText(/262[\s,]144/)
      await dns.scrollIntoViewIfNeeded()
      await expect(dns).toBeInViewport({ ratio: 0.99 })
      const search = page.getByRole('textbox', { name: copy('choice.search') })
      await search.fill('FQDN')
      await expect(choices.getByRole('option')).toHaveCount(1)
      await search.press('Enter')
      await expect(deliveryField(page, copy)).toBeFocused()
      await expect(deliveryField(page, copy)).toHaveText(/DNS.*FQDN/)
      await expect(
        page.getByRole('button', { name: copy('create.submit') }),
      ).toBeDisabled()
      await expect(page.getByText(/262[\s,]144/)).toBeVisible()
    })
  })
}
