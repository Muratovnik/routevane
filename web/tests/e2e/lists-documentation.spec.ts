import { expect } from '@playwright/test'
import { test } from './support/served-product'

// Use the bundled catalog and a new empty database. No external source is read.
// The reviewed frame for the two README files is in the test output directory.
test.use({
  locale: 'en-US',
  productData: 'lists-documentation',
  productCatalog: 'catalog',
  viewport: { width: 1280, height: 820 },
  reducedMotion: 'reduce',
})

test('the bundled lists are discoverable before any profile exists', async ({
  page,
  origin,
}, testInfo) => {
  await page.goto(origin + '/lists')
  await expect(page.getByRole('button', { name: 'New list' })).toBeVisible()
  await expect(page.getByText('YouTube', { exact: true }).first()).toBeVisible()
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  await page.screenshot({
    path: testInfo.outputPath('lists.png'),
    animations: 'disabled',
  })
})
