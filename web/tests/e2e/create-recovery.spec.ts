import { expect, type Page } from '@playwright/test'

import { englishCopy } from './support/copy'
import { chooseFormat } from './support/flows'
import { deliveryField, listMembership } from './support/queries'
import { test } from './support/served-product'

test.use({ locale: 'en-US', productData: 'create-recovery' })

const submit = (page: Page) =>
  page.getByRole('button', { name: englishCopy('create.submit'), exact: true })
const name = (page: Page) =>
  page.getByRole('textbox', { name: englishCopy('create.name'), exact: true })

const fillDraft = async (page: Page, origin: string, title: string) => {
  await page.goto(origin + '/profiles/new')
  await listMembership(page, 'Discord').check()
  await name(page).fill(title)
  await chooseFormat(page, /^Keenetic(?:\s|$)/)
  await submit(page).click()
}

const assertDraft = async (page: Page, title: string) => {
  await expect(name(page)).toHaveValue(title)
  await expect(deliveryField(page)).toHaveText('Keenetic')
  await expect(listMembership(page, 'Discord')).toBeChecked()
}

test('a definite refusal stays beside the action and preserves a retryable draft', async ({
  origin,
  page,
}) => {
  const title = 'Refused creation'
  await page.setViewportSize({ width: 320, height: 740 })
  await page.route(
    '**/v1/profiles',
    (route) => route.fulfill({ status: 503, json: { error: 'unavailable' } }),
    { times: 1 },
  )
  await fillDraft(page, origin, title)
  const error = page.getByText(englishCopy('create.failed'), { exact: true })
  await expect(error).toBeVisible()
  await expect(error).toBeInViewport({ ratio: 1 })
  await expect(submit(page)).toBeEnabled()
  await assertDraft(page, title)
  await submit(page).click()
  await expect(
    page.getByRole('heading', { level: 1, name: title }),
  ).toBeVisible()
})

test('a lost 201 exposes the committed profile without a second create or a blind build', async ({
  origin,
  page,
}) => {
  const title = 'Lost response'
  const saved: string[] = []
  const outputs: string[] = []
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname
    if (req.method() === 'POST' && /\/(?:outputs|build|deploy)$/.test(path))
      outputs.push(path)
  })
  await page.route('**/v1/profiles', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(201)
    const payload = (await response.json()) as { profile: { id: string } }
    saved.push(payload.profile.id)
    await route.abort()
  })
  await fillDraft(page, origin, title)
  await expect.poll(() => saved.length).toBe(1)
  const check = page.getByRole('button', {
    name: 'Check profiles',
    exact: true,
  })
  await expect(check).toBeFocused()
  await expect(page.getByText(englishCopy('create.failed'))).toHaveCount(0)
  await expect(submit(page)).toHaveCount(0)
  await assertDraft(page, title)
  await page.route('**/v1/profile-shelf/active', (route) => route.abort(), {
    times: 1,
  })
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Check profiles' })
  await expect(dialog.getByText(englishCopy('profiles.failed'))).toBeVisible()
  await expect(
    dialog.getByRole('button', { name: 'I checked, the profile is missing' }),
  ).toHaveCount(0)
  await dialog
    .getByRole('button', { name: englishCopy('action.retry') })
    .click()
  const existing = dialog.getByRole('link', { name: title, exact: true })
  await expect(existing).toHaveAttribute('href', '/profiles/' + saved[0])
  await page.keyboard.press('Escape')
  await expect(check).toBeFocused()
  await assertDraft(page, title)
  await check.click()
  await expect(existing).toHaveCount(1)
  page.once('dialog', (confirmation) => confirmation.accept())
  await existing.click()
  await expect(page).toHaveURL(origin + '/profiles/' + saved[0])
  await expect(
    page.getByRole('heading', { name: title, level: 1 }),
  ).toBeVisible()
  expect(saved).toHaveLength(1)
  expect(outputs).toEqual([])
})

test('a malformed success requires a read and a separate explicit new attempt', async ({
  origin,
  page,
}) => {
  const title = 'Invalid response'
  let attempts = 0
  await page.route('**/v1/profiles', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    attempts += 1
    if (attempts === 1)
      return route.fulfill({ status: 201, json: { profile: {} } })
    return route.continue()
  })
  await fillDraft(page, origin, title)
  const check = page.getByRole('button', {
    name: 'Check profiles',
    exact: true,
  })
  await expect(check).toBeFocused()
  await check.click()
  const dialog = page.getByRole('dialog', { name: 'Check profiles' })
  await dialog
    .getByRole('button', { name: 'I checked, the profile is missing' })
    .click()
  await expect(dialog).toHaveCount(0)
  await expect(submit(page)).toBeEnabled()
  await assertDraft(page, title)
  expect(attempts).toBe(1)
  await submit(page).click()
  await expect(
    page.getByRole('heading', { name: title, level: 1 }),
  ).toBeVisible()
  expect(attempts).toBe(2)
})
