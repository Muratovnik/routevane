import { expect } from '@playwright/test'
import { test } from './support/served-product'

test.use({
  locale: 'en-US',
  productData: 'list-import',
  launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
})

for (const width of [390, 1280]) {
  test(
    'combines checked files with local entries in a reusable list at ' + width,
    async ({ page, origin }, testInfo) => {
      await page.setViewportSize({ width, height: 850 })
      const name = 'OpenAI & Google AI ' + width
      const raw =
        'https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/openai'
      let failed = true
      const checked: string[] = []
      await page.route('**/v1/lists/inspect', async (route) => {
        const url: string = route.request().postDataJSON().url
        checked.push(url)
        if (url !== raw && failed) {
          failed = false
          return route.fulfill({ status: 422, json: { error: 'unavailable' } })
        }
        return route.fulfill({
          json:
            url === raw
              ? {
                  values: ['openai.example', 'chat.example'],
                  duplicates: 1,
                  skipped: 2,
                  refused: {},
                }
              : {
                  values: ['chat.example', 'ai.example'],
                  duplicates: 0,
                  skipped: 0,
                  refused: { prefix_too_wide: 1 },
                },
        })
      })
      await page.goto(origin + '/lists')
      await page.getByRole('button', { name: 'New list' }).click()
      const sheet = page.getByRole('dialog', { name: 'New list' })
      await sheet.getByLabel('Name', { exact: true }).fill(name)
      const links = sheet.getByLabel('Source URLs')
      await links.fill(
        'https://github.com/v2fly/domain-list-community/tree/master/data',
      )
      const check = sheet.getByRole('button', { name: 'Check sources' })
      await check.click()
      await expect(sheet.getByText(/Line 1 needs/)).toBeVisible()
      expect(checked).toHaveLength(0)
      await sheet.getByRole('button', { name: 'OpenAI · v2fly' }).click()
      await expect(links).toHaveValue(raw)
      await sheet
        .getByRole('button', { name: /Add a suggested source/ })
        .click()
      await page.getByRole('option', { name: /Google AI/ }).click()
      await check.click()
      await expect(sheet.getByText(/No usable entries/)).toBeInViewport()
      await expect(sheet.getByText(/Usable 2/)).toBeVisible()
      await check.click()
      await expect(
        sheet.getByText(/Before build — 3 unique · 2 duplicates/),
      ).toBeVisible()
      expect(checked.filter((url) => url === raw)).toHaveLength(1)
      expect(checked).toHaveLength(3)
      const geometry = await sheet.getByRole('article').evaluateAll((rows) =>
        rows.map((row) => ({
          left: row.getBoundingClientRect().left,
          overflow: row.scrollWidth - row.clientWidth,
        })),
      )
      expect(geometry).toHaveLength(2)
      expect(geometry[0]?.left).toBe(geometry[1]?.left)
      expect(geometry.every((row) => row.overflow <= 1)).toBe(true)
      await page.screenshot({ path: testInfo.outputPath('checked.png') })
      const copy = sheet.getByRole('switch', { name: 'Save a one-time copy' })
      await copy.click()
      const savedLinks = await links.inputValue()
      await links.fill('https://')
      await links.fill(savedLinks)
      await expect(copy).toBeChecked()
      await check.click()
      await expect(
        sheet.getByText(/Before build — 3 unique · 2 duplicates/),
      ).toBeVisible()
      await sheet
        .getByLabel('Add from file', { exact: true })
        .first()
        .setInputFiles({
          name: 'local.lst',
          mimeType: 'text/plain',
          buffer: Buffer.from('1.1.1.1\nChat.Example\nnot a rule\n1.1.1.1'),
        })
      await expect(
        sheet.getByText(/Before build — 4 unique · 4 duplicates/),
      ).toBeVisible()
      await sheet.getByRole('button', { name: 'Show entries' }).click()
      const created = page.waitForRequest(
        (r) => r.url() === origin + '/v1/lists' && r.method() === 'POST',
      )
      await sheet.getByRole('button', { name: 'Create', exact: true }).click()
      expect((await created).postDataJSON()).toEqual({
        title: name,
        domains: ['1.1.1.1', 'ai.example', 'chat.example', 'openai.example'],
      })
      await expect(
        page.getByRole('dialog', { name, exact: true }),
      ).toBeVisible()
      await page.reload()
      await expect(page.getByText(name, { exact: true }).first()).toBeVisible()
    },
  )
}
