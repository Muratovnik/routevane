/**
 * What a format's settings dialog offers, and that a choice made there is kept.
 *
 * The worker fixture in `support/served-product.ts` serves this suite alone,
 * over the data directory named below and the full catalog, whose formats are
 * the ones the cases below choose between.
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test'

import { audit } from './support/audits'
import { copyFor, type Copy } from './support/copy'
import { FORECAST_PATH } from './support/flows'
import { seedFormatProfile } from './support/format-profile'
import { chooseFormatAction, formatMenu, menuPanel } from './support/queries'
import { test } from './support/served-product'

test.use({ productData: 'format-settings', productCatalog: 'catalog' })

// The format names as the row menus announce them. A name the catalog
// translates is the only one that differs between the languages.
const TITLES = {
  en: {
    bat: 'Static IPv4 routes (BAT)',
    dns: 'DNS routes (FQDN groups)',
    mikrotik: 'Address lists (RSC)',
    openwrt: 'nftables sets via dnsmasq',
  },
  ru: {
    bat: 'Статические IPv4-маршруты (BAT)',
    dns: 'DNS-маршруты (группы FQDN)',
    mikrotik: 'Списки адресов (RSC)',
    openwrt: 'Наборы nftables через dnsmasq',
  },
} as const

const storedKeep = async (
  request: APIRequestContext,
  origin: string,
  outputId: string,
): Promise<boolean> => {
  const response = await request.get(`${origin}/v1/outputs/${outputId}`)
  expect(response.ok()).toBe(true)
  return ((await response.json()) as { keep_addresses: boolean }).keep_addresses
}

const openPublishing = async (
  page: Page,
  origin: string,
  profileId: string,
  copy: Copy,
): Promise<void> => {
  await page.goto(`${origin}/profiles/${profileId}`)
  await page
    .getByRole('tab', { name: copy('profile.tab.outputs'), exact: true })
    .click()
}

for (const language of ['en', 'ru'] as const) {
  test.describe(`format settings (${language})`, () => {
    test.use({ locale: language === 'ru' ? 'ru-RU' : 'en-US' })
    const copy = copyFor(language)
    const titles = TITLES[language]
    const dialogFor = (page: Page, title: string) =>
      page.getByRole('dialog', {
        name: copy('outputs.settings.title').replace('{target}', title),
      })
    const keepSwitch = (page: Page, title: string) =>
      dialogFor(page, title).getByRole('switch', {
        name: copy('outputs.keepAddresses'),
      })

    test('keeps the choice to hold addresses beside domains across a reload, for the formats that can hold it', async ({
      page,
      origin,
      assertProductAlive,
    }) => {
      test.setTimeout(120000)
      const seeded = await seedFormatProfile(
        page.request,
        origin,
        `Settings ${language}`,
        ['mikrotik', 'keenetic-dns'],
      )
      const mikrotik = seeded.outputs['mikrotik']!
      await openPublishing(page, origin, seeded.profileId, copy)

      // A format without group names has the switch and no prefix.
      await chooseFormatAction(
        page,
        titles.mikrotik,
        'outputs.menu.settings',
        copy,
      )
      const dialog = dialogFor(page, titles.mikrotik)
      const keep = keepSwitch(page, titles.mikrotik)
      await expect(keep).toBeVisible()
      await expect(keep).not.toBeChecked()
      await expect(
        dialog.getByRole('textbox', { name: copy('outputs.prefix') }),
      ).toHaveCount(0)
      expect(await audit(page, `format-settings-${language}`)).toEqual([])
      await keep.click()
      await expect(keep).toBeChecked()
      // A change is a draft until Save: nothing is stored yet.
      expect(await storedKeep(page.request, origin, mikrotik)).toBe(false)
      await dialog
        .getByRole('button', {
          name: copy('outputs.settings.save'),
          exact: true,
        })
        .click()
      await expect(dialog).toBeHidden()
      expect(await storedKeep(page.request, origin, mikrotik)).toBe(true)

      // The page read the format again, so reopening shows what was stored.
      await chooseFormatAction(
        page,
        titles.mikrotik,
        'outputs.menu.settings',
        copy,
      )
      await expect(keep).toBeChecked()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()

      await page.reload()
      await page
        .getByRole('tab', { name: copy('profile.tab.outputs'), exact: true })
        .click()
      await chooseFormatAction(
        page,
        titles.mikrotik,
        'outputs.menu.settings',
        copy,
      )
      await expect(keep).toBeChecked()
      await keep.click()
      await dialog
        .getByRole('button', {
          name: copy('outputs.settings.save'),
          exact: true,
        })
        .click()
      await expect(dialog).toBeHidden()
      expect(await storedKeep(page.request, origin, mikrotik)).toBe(false)

      // The domain-based Keenetic format has both of its settings in one
      // dialog, and one Save writes them.
      const dns = seeded.outputs['keenetic-dns']!
      await chooseFormatAction(page, titles.dns, 'outputs.menu.settings', copy)
      const dnsDialog = dialogFor(page, titles.dns)
      const prefix = dnsDialog.getByRole('textbox', {
        name: copy('outputs.prefix'),
      })
      await prefix.fill('both')
      await keepSwitch(page, titles.dns).click()
      await dnsDialog
        .getByRole('button', {
          name: copy('outputs.settings.save'),
          exact: true,
        })
        .click()
      await expect(dnsDialog).toBeHidden()
      expect(await storedKeep(page.request, origin, dns)).toBe(true)
      const stored = await page.request.get(`${origin}/v1/outputs/${dns}`)
      expect(await stored.json()).toMatchObject({ fqdn_group_prefix: 'both' })

      // The next forecast must weigh the file this saved output will build.
      const forecast = page.waitForResponse(origin + FORECAST_PATH)
      await page.reload()
      await page
        .getByRole('tab', {
          name: copy('profile.tab.composition'),
          exact: true,
        })
        .click()
      const preview = await forecast
      expect(preview.ok()).toBe(true)
      expect(preview.request().postDataJSON()).toMatchObject({
        fqdn_group_prefix: 'both',
        keep_addresses_targets: ['keenetic-dns'],
      })
      assertProductAlive()
    })

    test('writes the choice and builds at once from Rebuild now', async ({
      page,
      origin,
    }) => {
      const seeded = await seedFormatProfile(
        page.request,
        origin,
        `Rebuild ${language}`,
        ['mikrotik'],
      )
      const mikrotik = seeded.outputs['mikrotik']!
      await openPublishing(page, origin, seeded.profileId, copy)

      await chooseFormatAction(
        page,
        titles.mikrotik,
        'outputs.menu.settings',
        copy,
      )
      await keepSwitch(page, titles.mikrotik).click()
      const built = page.waitForResponse(
        (response) =>
          response.url() === `${origin}/v1/outputs/${mikrotik}/build` &&
          response.request().method() === 'POST',
      )
      await dialogFor(page, titles.mikrotik)
        .getByRole('button', { name: copy('outputs.settings.rebuild') })
        .click()
      expect((await built).ok()).toBe(true)
      await expect(dialogFor(page, titles.mikrotik)).toBeHidden()
      expect(await storedKeep(page.request, origin, mikrotik)).toBe(true)
    })

    test('offers no settings to a format that cannot hold the choice', async ({
      page,
      origin,
    }) => {
      const seeded = await seedFormatProfile(
        page.request,
        origin,
        `No settings ${language}`,
        ['keenetic', 'openwrt'],
      )
      await openPublishing(page, origin, seeded.profileId, copy)

      for (const title of [titles.bat, titles.openwrt]) {
        await formatMenu(page, title, copy).click()
        await expect(
          menuPanel(page).getByRole('menuitem', {
            name: copy('outputs.menu.rebuild'),
            exact: true,
          }),
        ).toBeVisible()
        await expect(
          menuPanel(page).getByRole('menuitem', {
            name: copy('outputs.menu.settings'),
            exact: true,
          }),
        ).toHaveCount(0)
        await page.keyboard.press('Escape')
        await expect(menuPanel(page)).toHaveCount(0)
      }
    })
  })
}
