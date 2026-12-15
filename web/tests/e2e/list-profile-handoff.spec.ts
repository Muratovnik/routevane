import { expect } from '@playwright/test'

import { audit } from './support/audits'
import { copyFor, englishCopy } from './support/copy'
import { chooseFormat } from './support/flows'
import { listMembership, selectedListRows } from './support/queries'
import { test } from './support/served-product'

// Match the product's full library so the new custom list starts below the
// fold. A tiny fixture would mask a handoff that left its selection invisible.
test.use({ productData: 'list-profile-handoff', productCatalog: 'catalog' })

test.describe('a long held draft', () => {
  test.use({ locale: 'en-US', viewport: { width: 320, height: 740 } })

  test('the locked list can still be scrolled from the keyboard while the result is unknown', async ({
    page,
    origin,
  }) => {
    const result = await page.request.post(origin + '/v1/lists', {
      headers: { Origin: origin, 'X-Routevane-Request': '1' },
      data: { title: 'Keyboard recovery', domains: ['203.0.113.17'] },
    })
    expect(result.ok()).toBe(true)
    const { list } = (await result.json()) as { list: { id: string } }
    await page.route('**/v1/profiles', (route) =>
      route.fulfill({ status: 503, body: '' }),
    )
    await page.goto(origin + '/profiles/new#list=' + list.id)
    await chooseFormat(page, /IPv4.*BAT/i)
    await page
      .getByRole('button', { name: englishCopy('create.submit'), exact: true })
      .click()
    const check = page.getByRole('button', {
      name: englishCopy('create.check'),
      exact: true,
    })
    await expect(check).toBeFocused()
    expect(await audit(page, 'read-only-composition')).toEqual([])
    const frame = page.getByRole('region', {
      name: englishCopy('create.lists'),
      exact: true,
    })
    await page.keyboard.press('Shift+Tab')
    await expect(frame).toBeFocused()
    const offset = () => frame.evaluate((element) => element.scrollTop)
    await page.keyboard.press('Home')
    await expect.poll(offset).toBe(0)
    await page.keyboard.press('PageDown')
    await expect.poll(offset).toBeGreaterThan(0)
    await page.keyboard.press('Tab')
    await expect(check).toBeFocused()
    await expect(listMembership(page, 'Keyboard recovery')).toBeChecked()
  })
})

for (const language of ['ru', 'en'] as const) {
  test.describe(language, () => {
    test.use({ locale: language === 'ru' ? 'ru-RU' : 'en-US' })

    test('a library list starts an editable profile without publishing it', async ({
      origin,
      page,
      request,
    }) => {
      const copy = copyFor(language)
      const title = 'Imported services ' + language
      const result = await request.post(origin + '/v1/lists', {
        headers: { Origin: origin, 'X-Routevane-Request': '1' },
        data: { title, domains: ['203.0.113.17'] },
      })
      expect(result.ok()).toBe(true)
      const { list } = (await result.json()) as { list: { id: string } }
      const mutations: string[] = []
      page.on('request', (request) => {
        const path = new URL(request.url()).pathname
        if (
          request.method() === 'POST' &&
          (path === '/v1/profiles' || /\/(?:build|deploy)$/.test(path))
        )
          mutations.push(path)
      })
      await page.goto(origin + '/lists#list=' + list.id)
      const card = page.getByRole('dialog', { name: title, exact: true })
      const compose = card.getByRole('link', {
        name: copy('listCard.createProfile'),
        exact: true,
      })
      await expect(compose).toHaveAttribute(
        'href',
        '/profiles/new#list=' + list.id,
      )
      await compose.click()
      await expect(page).toHaveURL(origin + '/profiles/new#list=' + list.id)
      await expect(selectedListRows(page)).toHaveCount(1)
      const chosen = listMembership(page, title)
      await expect(chosen).toBeChecked()
      await expect(chosen).toBeInViewport({ ratio: 1 })
      await expect(
        page.getByRole('heading', { name: copy('create.title') }),
      ).toBeInViewport({ ratio: 1 })
      await chosen.uncheck()
      await expect(selectedListRows(page)).toHaveCount(0)
      await chosen.check()
      await expect(selectedListRows(page)).toHaveCount(1)
      await expect(page.getByText(copy('create.listMissing'))).toHaveCount(0)
      expect(mutations).toEqual([])

      await page.goto(origin + '/lists')
      await page.goto(origin + '/profiles/new#list=removed-list')
      await expect(
        page.getByText(copy('create.listMissing'), { exact: true }),
      ).toBeVisible()
      await expect(
        page.getByRole('textbox', { name: copy('create.name'), exact: true }),
      ).toBeInViewport({ ratio: 1 })
      await expect(selectedListRows(page)).toHaveCount(0)
      await listMembership(page, title).check()
      await expect(page.getByText(copy('create.listMissing'))).toHaveCount(0)
      expect(mutations).toEqual([])
    })
  })
}
