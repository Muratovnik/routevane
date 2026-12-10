import { expect } from '@playwright/test'

import { copyFor } from './support/copy'
import { listMembership, selectedListRows } from './support/queries'
import { test } from './support/served-product'

test.use({ productData: 'list-profile-handoff' })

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
      await expect(selectedListRows(page)).toHaveCount(0)
      await listMembership(page, title).check()
      await expect(page.getByText(copy('create.listMissing'))).toHaveCount(0)
      expect(mutations).toEqual([])
    })
  })
}
