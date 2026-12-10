import { expect } from '@playwright/test'

import { englishCopy as copy } from './support/copy'
import { seedFormatProfile } from './support/format-profile'
import { chooseFormatAction } from './support/queries'
import { test } from './support/served-product'

test.use({
  productData: 'router-comparison',
  productCatalog: 'catalog',
  locale: 'en-US',
})

test('reject is stored per list and copying a compared group changes only the profile', async ({
  origin,
  page,
  request,
}) => {
  const title = 'Router comparison'
  const { listId, profileId, outputs } = await seedFormatProfile(
    request,
    origin,
    title,
    ['keenetic-dns'],
  )
  const outputId = outputs['keenetic-dns']!
  const outputURL = origin + '/v1/outputs/' + outputId
  await page.goto(origin + '/profiles/' + profileId + '#tab=outputs')
  await chooseFormatAction(
    page,
    'DNS routes (FQDN groups)',
    'outputs.menu.settings',
    copy,
  )
  const settings = page.getByRole('dialog')
  const reject = settings.getByRole('switch', {
    name: title + ' list',
    exact: true,
  })
  await expect(reject).not.toBeChecked()
  await reject.click()
  await settings
    .getByRole('button', { name: copy('outputs.settings.save'), exact: true })
    .click()
  await expect(settings).toBeHidden()
  const readOutput = async () => {
    const response = await request.get(outputURL)
    expect(response.ok()).toBe(true)
    return (await response.json()) as {
      latest_artifact_id: string
      fqdn_reject_lists: string[]
    }
  }
  expect((await readOutput()).fqdn_reject_lists).toEqual([listId])
  const built = await request.post(outputURL + '/build', {
    headers: { Origin: origin, 'X-Routevane-Request': '1' },
    data: {},
  })
  expect(built.ok(), await built.text()).toBe(true)
  const artifact = (await readOutput()).latest_artifact_id
  expect(artifact).toMatch(/^[a-f0-9]{32}$/)

  const previewRequests: { confirm: boolean; compare?: boolean }[] = []
  const group = {
    name: 'study',
    description: 'Office services',
    interface: 'Wireguard0',
    gateway: '',
    auto: true,
    reject: true,
    ambiguous: false,
    excluded: false,
    entries: ['office.example', 'docs.example'],
    on_router: 1,
    after_send: 1,
    uncovered_on_router: ['docs.example'],
    uncovered_after_send: ['docs.example'],
  }
  await page.route(
    origin + '/v1/artifacts/' + artifact + '/deploy',
    async (route) => {
      const body = route.request().postDataJSON() as {
        confirm: boolean
        compare?: boolean
      }
      previewRequests.push({ confirm: body.confirm, compare: body.compare })
      await route.fulfill({
        json: {
          plan: {
            artifact_id: artifact,
            artifact_hash: 'a'.repeat(64),
            target_id: 'keenetic-dns',
            title: 'DNS routes (FQDN groups)',
            deployer_id: 'keenetic-fqdn',
            size_bytes: 64,
            comparison: {
              groups: [
                group,
                {
                  ...group,
                  name: 'ambiguous',
                  description: 'Other VPN',
                  reject: false,
                  ambiguous: true,
                },
              ],
              routes: [],
            },
          },
        },
      })
    },
  )
  await page.reload()
  await page.goto(
    origin + '/profiles/' + profileId + '#tab=outputs&send=' + outputId,
  )
  const sheet = page.getByRole('dialog')
  await sheet
    .getByLabel(copy('deploy.field.address.keenetic-dns'), { exact: true })
    .fill('http://192.0.2.7')
  await sheet
    .getByLabel(copy('deploy.field.account.keenetic-dns'), { exact: true })
    .fill('admin')
  await sheet
    .getByLabel(copy('deploy.field.password.keenetic-dns'), { exact: true })
    .fill('test-only')
  await sheet
    .getByLabel(copy('deploy.field.interface.keenetic-dns'), { exact: true })
    .fill(group.interface)
  await sheet
    .getByRole('button', { name: copy('compare.action'), exact: true })
    .click()
  await expect(
    sheet.getByRole('heading', { name: copy('compare.title'), exact: true }),
  ).toBeVisible()
  expect(previewRequests).toEqual([{ confirm: false, compare: true }])
  await expect(
    sheet.getByRole('button', { name: copy('send.apply'), exact: true }),
  ).toHaveCount(0)
  const eligible = sheet.getByRole('article').filter({
    has: page.getByRole('heading', { name: group.description, exact: true }),
  })
  const ambiguous = sheet.getByRole('article').filter({
    has: page.getByRole('heading', { name: 'Other VPN', exact: true }),
  })
  await expect(
    ambiguous.getByRole('button', { name: copy('compare.transfer') }),
  ).toHaveCount(0)
  await expect(ambiguous).toContainText(copy('compare.ineligible'))
  await expect(ambiguous).not.toContainText(copy('compare.protectionGap'))
  await expect(eligible).toContainText(copy('compare.protectionGap'))
  await eligible
    .getByText(copy('compare.details').replace('{count}', '2'), { exact: true })
    .click()
  await expect(eligible).toContainText('docs.example')
  await expect(eligible).toContainText(copy('compare.copyProtected'))
  const written = page.waitForResponse(
    (response) =>
      response.url() === outputURL + '/import-fqdn-group' &&
      response.request().method() === 'POST',
  )
  await eligible
    .getByRole('button', { name: copy('compare.transfer'), exact: true })
    .click()
  const response = await written
  expect(response.ok(), await response.text()).toBe(true)
  const { list } = (await response.json()) as {
    list: { id: string; title: string }
  }
  expect(list.title).toBe(group.description)
  await expect(
    sheet.getByText(copy('compare.saved'), { exact: true }),
  ).toBeVisible()
  const loaded = await request.get(origin + '/v1/profiles/' + profileId)
  expect(loaded.ok()).toBe(true)
  expect(
    ((await loaded.json()) as { profile: { lists: string[] } }).profile.lists,
  ).toContain(list.id)
  expect((await readOutput()).fqdn_reject_lists).toEqual(
    expect.arrayContaining([listId, list.id]),
  )
  expect(previewRequests).toEqual([{ confirm: false, compare: true }])
})
