/** Creating a category or a list, and what belongs to which of them. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  activeCategory,
  catalogResponse,
  catalogRoutes,
  CATEGORIES,
  CATEGORY_NAME_FIELD,
  fillField,
  json,
  LISTS,
  NEW_CATEGORY,
  NEW_LIST,
  openCategory,
  renderLibrary,
  resetLibrary,
  restoreGlobals,
  rowNames,
  stubAPI,
  UNCATEGORIZED,
} from './support/library'

describe('creating categories and lists', () => {
  beforeEach(resetLibrary)
  afterEach(restoreGlobals)

  it.each([
    {
      status: 503,
      refusal: { error: 'unavailable' },
      text: 'The list was not added to the category.',
    },
    {
      status: 422,
      refusal: {
        error: 'operation failed',
        code: 'library_capacity_limit',
        resource: 'memberships',
        projected: 16385,
        maximum: 16384,
      },
      text: '16,385 category changes across the library, limit 16,384.',
    },
  ])(
    'keeps an existing list selected without claiming creation after a $status refusal',
    async ({ status, refusal, text }) => {
      const { keys } = stubAPI({
        ...catalogRoutes(),
        'POST /v1/categories/video/update': () => json(refusal, status),
      })
      const screen = await renderLibrary('#category=video')
      await screen.getByRole('button', { name: NEW_LIST }).click()
      await screen.getByText('Existing list').click()
      const sheet = screen.getByRole('dialog', { name: 'Add an existing list' })
      await sheet.getByRole('button', { name: 'List Choose a list' }).click()
      await screen.getByLabelText('Search').fill('Steam')
      await screen.getByRole('option', { name: /^Steam/ }).click()
      await sheet.getByRole('button', { name: 'Add', exact: true }).click()
      await expect
        .element(sheet.getByText('The change was not saved'))
        .toBeVisible()
      expect(sheet.element().textContent).not.toContain('list was created')
      expect(sheet.element().textContent).toContain(text)
      await expect
        .element(sheet.getByRole('button', { name: 'List Steam' }))
        .toBeVisible()
      expect(keys().filter((key) => key.startsWith('POST'))).toEqual([
        'POST /v1/categories/video/update',
      ])
    },
  )

  it('creates a category and opens it', async () => {
    const created = {
      custom: true,
      id: 'custom-1234567890abcdef',
      lists: [],
      title: 'Дом',
    }
    const { keys } = stubAPI({
      ...catalogRoutes([...CATEGORIES, created]),
      'POST /v1/categories': () => json({ category: created }, 201),
    })
    const screen = await renderLibrary()
    await expect.element(screen.getByRole('table')).toBeVisible()

    await screen.getByRole('button', { name: NEW_CATEGORY }).click()
    await fillField(
      screen.getByRole('dialog', { name: NEW_CATEGORY }),
      CATEGORY_NAME_FIELD,
      'Дом',
    )
    await screen
      .getByRole('dialog', { name: NEW_CATEGORY })
      .getByRole('button', { name: 'Create' })
      .click()

    await vi.waitFor(() => {
      expect(keys()).toEqual([
        'GET /v1/lists',
        'GET /v1/targets',
        'POST /v1/categories',
        'GET /v1/lists',
        'GET /v1/targets',
      ])
    })
    // A category made to be filled has to be the one on screen.
    await vi.waitFor(() => {
      expect(activeCategory(screen)).toBe('Дом')
    })
  })

  // The server works the overlay out itself, so an edit states the whole
  // membership the operator wants rather than the one list that moved.
  it('allows creation but disables adding an existing list when every list is already included', async () => {
    const full = { ...CATEGORIES[0]!, lists: LISTS.map((item) => item.id) }
    const { keys } = stubAPI({
      ...catalogRoutes(),
      'GET /v1/lists': () => catalogResponse([full]),
    })
    const screen = await renderLibrary('#category=communication')
    await screen.getByRole('button', { name: NEW_LIST }).click()
    await screen.getByText('Existing list').click()
    await expect
      .element(screen.getByText('Every list is already in this category.'))
      .toBeVisible()
    const dialog = screen.getByRole('dialog')
    await expect
      .element(dialog.getByRole('button', { name: 'Add', exact: true }))
      .toBeDisabled()
    await dialog.getByText('New list', { exact: true }).click()
    await expect
      .element(dialog.getByRole('button', { name: 'Create', exact: true }))
      .toBeEnabled()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(keys().filter((key) => key.startsWith('POST'))).toEqual([])
  })

  it('adds a list to a category from the whole catalog', async () => {
    const widened = CATEGORIES.map((category) =>
      category.id === 'video'
        ? { ...category, lists: ['youtube', 'steam'] }
        : category,
    )
    const { calls } = stubAPI({
      ...catalogRoutes(widened),
      'POST /v1/categories/video/update': () => json({ category: widened[1] }),
    })
    const screen = await renderLibrary()
    await expect.element(screen.getByRole('table')).toBeVisible()

    await openCategory(screen, 'Video')
    await screen.getByRole('button', { name: NEW_LIST }).click()

    const sheet = screen.getByRole('dialog', { name: NEW_LIST })
    // The native radio is kept out of sight; its segment is the hit area.
    await sheet.getByText('Existing list').click()

    // The dialog is named for the act the choice selected, and the other act
    // goes back to the first name when the choice is undone.
    const existing = screen.getByRole('dialog', {
      name: 'Add an existing list',
    })
    await expect.element(existing).toBeVisible()
    await expect
      .element(screen.getByRole('dialog', { name: NEW_LIST }))
      .not.toBeInTheDocument()
    await existing.getByRole('button', { name: 'Add', exact: true }).click()
    const picker = existing.getByRole('button', { name: 'List Choose a list' })
    await expect.element(picker).toHaveAttribute('aria-invalid', 'true')
    await picker.click()
    await screen.getByLabelText('Search').fill('Steam')
    await screen.getByRole('option', { name: /^Steam/ }).click()
    await expect
      .element(existing.getByRole('button', { name: 'List Steam' }))
      .not.toHaveAttribute('aria-invalid')
    await existing.getByRole('button', { name: 'Add' }).click()

    await vi.waitFor(() => {
      const write = calls.find(
        (call) => call.key === 'POST /v1/categories/video/update',
      )
      expect(write?.body).toBe(JSON.stringify({ lists: ['youtube', 'steam'] }))
    })
  })

  it('clears the missing entry error when a source supplies the list', async () => {
    stubAPI({
      ...catalogRoutes(),
      'POST /v1/lists/inspect': () =>
        json({
          values: ['example.org'],
          skipped: 0,
          duplicates: 0,
          refused: {},
        }),
    })
    const screen = await renderLibrary()
    await screen.getByRole('button', { name: NEW_LIST }).click()
    const sheet = screen.getByRole('dialog', { name: NEW_LIST })
    await fillField(sheet, CATEGORY_NAME_FIELD, 'Checked source')
    await sheet.getByRole('button', { name: 'Create' }).click()
    const error = sheet.getByText('List at least one entry.')
    await expect.element(error).toBeVisible()
    await fillField(sheet, 'Source URLs', 'https://example.org/hosts.txt')
    await sheet.getByRole('button', { name: 'Check sources' }).click()
    await expect
      .element(sheet.getByText(/Before build — 1 unique/))
      .toBeVisible()
    await expect.element(error).not.toBeInTheDocument()
  })

  it('creates a new list in the same sheet and opens its card', async () => {
    const created = {
      id: 'custom-created-list',
      title: 'Local list',
      domains: ['local.example'],
    }
    const { calls } = stubAPI({
      ...catalogRoutes(),
      'POST /v1/lists': () => json({ list: created }, 201),
      'GET /v1/lists/custom-created-list/contents': () =>
        json({
          list_id: created.id,
          rows: [
            {
              value: 'local.example',
              kind: 'domain',
              origin: 'manual',
              enabled: true,
              definition: true,
            },
          ],
          sources: [],
          observed: true,
        }),
    })
    const screen = await renderLibrary()
    await expect.element(screen.getByRole('table')).toBeVisible()
    await openCategory(screen, UNCATEGORIZED)
    await screen.getByRole('button', { name: NEW_LIST }).click()

    const sheet = screen.getByRole('dialog', { name: NEW_LIST })
    await expect.element(sheet).toHaveClass('rv-dialog--panel')
    // The format is the example in the field; what it means is behind an
    // informer beside the label, not a sentence under it.
    await expect
      .element(
        sheet.getByRole('textbox', {
          name: 'Domains, IP addresses and networks',
        }),
      )
      .toHaveAttribute('placeholder', 'example.com\n192.0.2.7\n198.51.100.0/24')
    await expect
      .element(sheet.getByRole('button', { name: 'More information' }))
      .toBeVisible()
    await fillField(screen, CATEGORY_NAME_FIELD, created.title)
    await fillField(
      screen,
      'Domains, IP addresses and networks',
      created.domains.join('\n'),
    )
    await sheet.getByRole('button', { name: 'Create' }).click()

    // The sheet gives way to the new list's own card, where its entries and
    // sources are edited next.
    await expect
      .element(screen.getByRole('dialog', { name: NEW_LIST }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('dialog', { name: created.title }))
      .toBeVisible()
    expect(calls.filter((call) => call.key === 'POST /v1/lists')).toEqual([
      {
        body: JSON.stringify({
          title: created.title,
          domains: created.domains,
        }),
        key: 'POST /v1/lists',
      },
    ])
    expect(rowNames(screen)).toContain(created.title)
  })

  it.each([
    [
      'an error answer',
      () => Promise.resolve(json({ error: 'refused' }, 500)),
      'The service received the request but answered with an error. Try again.',
    ],
    [
      'a lost request',
      () => Promise.reject(new TypeError('Failed to fetch')),
      'The local service did not answer. Check that Routevane is running.',
    ],
  ])(
    'words a list that could not be created by what happened: %s',
    async (_case, respond, said) => {
      stubAPI({ ...catalogRoutes(), 'POST /v1/lists': respond })
      const screen = await renderLibrary()
      await expect.element(screen.getByRole('table')).toBeVisible()
      await openCategory(screen, 'Video')
      await screen.getByRole('button', { name: NEW_LIST }).click()

      const sheet = screen.getByRole('dialog', { name: NEW_LIST })
      await fillField(sheet, CATEGORY_NAME_FIELD, 'Home hosts')
      await fillField(
        sheet,
        'Domains, IP addresses and networks',
        'local.example',
      )
      await sheet.getByRole('button', { name: 'Create' }).click()

      await expect
        .element(
          sheet.getByText(`The change could not be saved. ${said}`, {
            exact: true,
          }),
        )
        .toBeVisible()
    },
  )

  it('retries only category attachment after a list was already created', async () => {
    const created = {
      domains: ['local.example'],
      id: 'custom-created-once',
      title: 'Local list',
    }
    const catalogCreated = {
      categories: ['video'],
      custom: true,
      domains: [{ include_subdomains: true, value: 'local.example' }],
      id: created.id,
      title: created.title,
    }
    const widened = CATEGORIES.map((category) =>
      category.id === 'video'
        ? { ...category, lists: ['youtube', created.id] }
        : category,
    )
    const reads: string[] = []
    const attachments: string[] = []
    const { calls } = stubAPI({
      'GET /v1/lists': () => {
        reads.push('read')
        return catalogResponse(
          reads.length > 1 ? widened : CATEGORIES,
          reads.length > 1 ? [...LISTS, catalogCreated] : LISTS,
        )
      },
      'GET /v1/targets': () => json({ targets: [] }),
      'POST /v1/lists': () => json({ list: created }, 201),
      'POST /v1/categories/video/update': () => {
        attachments.push('attach')
        return attachments.length === 1
          ? json({ error: 'controlled attachment failure' }, 503)
          : json({ category: widened[1] })
      },
    })
    const screen = await renderLibrary()
    await expect.element(screen.getByRole('table')).toBeVisible()
    await openCategory(screen, 'Video')
    await screen.getByRole('button', { name: NEW_LIST }).click()

    const sheet = screen.getByRole('dialog', { name: NEW_LIST })
    await fillField(sheet, CATEGORY_NAME_FIELD, created.title)
    await fillField(
      sheet,
      'Domains, IP addresses and networks',
      'local.example',
    )
    await sheet.getByRole('button', { name: 'Create' }).click()

    // The list exists now, so the sheet stops offering to create it again and
    // offers only the step that failed.
    await expect
      .element(
        screen.getByText('The list was created but was not added', {
          exact: false,
        }),
      )
      .toBeVisible()
    await expect
      .element(sheet.getByLabelText(CATEGORY_NAME_FIELD))
      .not.toBeInTheDocument()

    await screen.getByRole('button', { name: 'Try adding again' }).click()

    await expect
      .element(screen.getByRole('dialog', { name: created.title }))
      .toBeVisible()
    expect(calls.filter((call) => call.key === 'POST /v1/lists')).toHaveLength(
      1,
    )
    expect(
      calls.filter((call) => call.key === 'POST /v1/categories/video/update'),
    ).toHaveLength(2)
    await screen
      .getByRole('dialog', { name: created.title })
      .getByRole('button', { name: 'Close', exact: true })
      .click()
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
    expect(rowNames(screen)).toContain(created.title)
  })
})
