import { describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterLink } from 'vue-router'

import type { MenuItem } from '@/shared/ui/types'
import RvMenu from '@/shared/ui/RvMenu.vue'

import { contrast, inTheme, paintedToken } from './support/contrast'

const GLOBAL = { stubs: { NuxtLink: true } }

// Every panel is a viewport overlay portalled to the document, so it is read
// there rather than inside the component that opened it. The innermost one is
// the last: a submenu is its own panel on top of the menu that opened it.
const panels = () => page.getByRole('menu')
const innermost = () => panels().last()

// An open panel is modal, so everything behind it — the trigger included — is
// hidden from assistive technology while it stands. Reading the trigger's
// expanded state during that time needs a query that reaches hidden content.
const hidden = (name: string) =>
  page.getByRole('button', { includeHidden: true, name })

const renderMenu = (props: { items: MenuItem[]; label: string }) =>
  render(RvMenu, { global: GLOBAL, props })

describe('RvMenu', () => {
  // The panel must not belong to whatever container the trigger sits in: a
  // table that owned it would grow its own scroll box around it.
  it('opens a panel that lives outside the trigger container', async () => {
    const screen = await renderMenu({
      items: [{ key: 'download', label: 'Keenetic · BAT' }],
      label: 'Выбрать формат',
    })

    const trigger = screen.getByRole('button', { name: 'Выбрать формат' })
    await expect.element(innermost()).not.toBeInTheDocument()

    await trigger.click()

    const opened = innermost()
    await expect.element(opened).toBeVisible()
    await expect.element(opened).toHaveClass('rv-menu__panel')
    expect(screen.container.contains(opened.element())).toBe(false)
    await expect
      .element(screen.getByRole('menuitem', { name: 'Keenetic · BAT' }))
      .toBeVisible()
    await expect
      .element(hidden('Выбрать формат'))
      .toHaveAttribute('aria-expanded', 'true')
  })

  // A menu is a raised surface: in dark a shadow lifts nothing, so the panel is
  // a step lighter than the page and drawn with the overlay hairline, and the
  // row under the keyboard is a further step on that ground.
  it.each(['dark', 'light'] as const)(
    'stands raised from the canvas, with a hairline, in the %s theme',
    async (theme) => {
      await inTheme(theme, async () => {
        const screen = await renderMenu({
          items: [
            { key: 'open', label: 'Открыть' },
            { key: 'archive', label: 'В архив' },
          ],
          label: 'Действия',
        })
        await screen.getByRole('button', { name: 'Действия' }).click()
        await userEvent.keyboard('{ArrowDown}')

        const panel = getComputedStyle(innermost().element())
        const canvas = paintedToken('--rv-color-canvas')
        expect(panel.backgroundColor).toBe(
          paintedToken('--rv-color-surface-raised'),
        )
        expect(panel.backgroundColor).not.toBe(canvas)
        expect(panel.borderTopColor).toBe(
          paintedToken('--rv-color-rule-raised'),
        )
        expect(parseFloat(panel.borderTopWidth)).toBeGreaterThan(0)
        const row = screen.getByRole('menuitem', { name: 'Открыть' })
        await expect.element(row).toHaveFocus()
        const highlighted = getComputedStyle(row.element())
        expect(highlighted.backgroundColor).toBe(
          paintedToken('--rv-color-surface-raised-hover'),
        )
        expect(
          contrast(highlighted.color, highlighted.backgroundColor),
        ).toBeGreaterThanOrEqual(4.5)
      })
    },
  )

  // An unavailable trigger reads as unavailable beside the same trigger when it
  // is available: the disabled ink at full opacity rather than a faded copy of
  // the available one, no ground, and no ground under a pointer either.
  it.each(['dark', 'light'] as const)(
    'draws an unavailable trigger flat in the %s theme',
    async (theme) => {
      await inTheme(theme, async () => {
        const items: MenuItem[] = [{ key: 'open', label: 'Open' }]
        const screen = await render(RvMenu, {
          global: GLOBAL,
          props: { items, label: 'Open actions' },
        })
        await render(RvMenu, {
          global: GLOBAL,
          props: { disabled: true, items, label: 'Closed actions' },
        })
        await render(RvMenu, {
          global: GLOBAL,
          props: {
            disabled: true,
            items,
            label: 'Closed choice',
            triggerText: 'Format',
          },
        })
        const paint = (name: string) =>
          getComputedStyle(
            screen.getByRole('button', { name, exact: true }).element(),
          )
        const enabled = paint('Open actions')

        for (const name of ['Closed actions', 'Closed choice']) {
          const closed = screen.getByRole('button', { name, exact: true })
          await expect.element(closed).toBeDisabled()
          await closed.hover()
          const style = paint(name)
          expect(style.opacity, name).toBe('1')
          expect(style.color, name).toBe(
            paintedToken('--rv-color-ink-disabled'),
          )
          expect(style.color, name).not.toBe(enabled.color)
          expect(style.backgroundColor, name).toBe('rgba(0, 0, 0, 0)')
          expect(style.cursor, name).toBe('not-allowed')
          expect(
            contrast(style.color, paintedToken('--rv-color-canvas')),
            name,
          ).toBeGreaterThanOrEqual(3)
        }
      })
    },
  )

  it.each(['dark', 'light'] as const)(
    'keeps unavailable items and icons legible on raised surfaces in %s',
    async (theme) => {
      await inTheme(theme, async () => {
        const screen = await renderMenu({
          label: 'Options',
          items: [
            { key: 'use', label: 'Use', icon: 'plus' },
            { key: 'remove', label: 'Remove', icon: 'trash', disabled: true },
          ],
        })
        await screen.getByRole('button', { name: 'Options' }).click()
        const unavailable = screen.getByRole('menuitem', { name: 'Remove' })
        const ink = getComputedStyle(unavailable.element()).color
        expect(ink).toBe(paintedToken('--rv-color-ink-disabled-raised'))
        expect(
          getComputedStyle(unavailable.getByTestId('rv-icon').element()).color,
        ).toBe(ink)
        expect(
          getComputedStyle(
            screen.getByRole('menuitem', { name: 'Use' }).element(),
          ).color,
        ).not.toBe(ink)
        for (const role of [
          '--rv-color-surface-raised',
          '--rv-color-surface-raised-hover',
        ])
          expect(contrast(ink, paintedToken(role))).toBeGreaterThanOrEqual(3)
      })
    },
  )

  // A trigger that names itself with words draws no glyph before them unless one
  // is given; the overflow trigger stays the three dots. The glyphs are
  // aria-hidden decoration, so they are counted by their hook.
  it('draws a leading glyph on a text trigger only when one is passed', async () => {
    const items: MenuItem[] = [{ key: 'open', label: 'Open' }]
    const glyphs = (name: string): number =>
      page
        .getByRole('button', { name, exact: true })
        .element()
        .querySelectorAll('[data-testid="rv-icon"]').length
    await render(RvMenu, {
      global: GLOBAL,
      props: { items, label: 'Plain actions' },
    })
    await render(RvMenu, {
      global: GLOBAL,
      props: { items, label: 'Text choice', triggerText: 'New lists' },
    })
    await render(RvMenu, {
      global: GLOBAL,
      props: {
        items,
        label: 'Text choice with glyph',
        triggerIcon: 'plus',
        triggerText: 'Add',
      },
    })

    // The three dots alone.
    expect(glyphs('Plain actions')).toBe(1)
    // Only the chevron after the words.
    expect(glyphs('Text choice')).toBe(1)
    const text = page
      .getByRole('button', { name: 'Text choice', exact: true })
      .element()
    expect(text.firstElementChild?.tagName).toBe('SPAN')
    // The glyph that was passed, and the chevron.
    expect(glyphs('Text choice with glyph')).toBe(2)
  })

  it('emits the chosen key and closes', async () => {
    const screen = await renderMenu({
      items: [
        { key: 'open', label: 'Открыть' },
        { key: 'archive', label: 'В архив' },
      ],
      label: 'Действия',
    })

    const trigger = screen.getByRole('button', { name: 'Действия' })
    await trigger.click()
    await screen.getByRole('menuitem', { name: 'В архив' }).click()

    expect(screen.emitted('select')).toEqual([['archive']])
    await expect.element(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('drills into grouped choices and returns without closing the menu', async () => {
    const screen = await renderMenu({
      items: [
        { key: 'open', label: 'Открыть' },
        {
          children: [
            { key: 'json', label: 'JSON · все правила' },
            { key: 'bat', label: 'BAT · маршруты' },
          ],
          key: 'download',
          label: 'Скачать',
        },
      ],
      label: 'Действия',
    })

    const trigger = screen.getByRole('button', { name: 'Действия' })
    await trigger.click()

    const group = screen.getByRole('menuitem', { name: 'Скачать' })
    await expect.element(group).toHaveAttribute('aria-haspopup', 'menu')

    // Enter by keyboard so the pointer's delayed hover opener is not still
    // queued when ArrowLeft closes the group. Verify focus before each step.
    await userEvent.keyboard('{End}')
    await expect.element(group).toHaveFocus()
    await userEvent.keyboard('{ArrowRight}')
    await expect
      .element(screen.getByRole('menuitem', { name: 'JSON · все правила' }))
      .toHaveFocus()

    // The submenu is its own panel; the menu that opened it is still standing.
    await expect
      .element(screen.getByRole('menuitem', { name: 'JSON · все правила' }))
      .toBeVisible()
    expect(panels().all()).toHaveLength(2)

    // Leaving the group closes only the group: the keyboard walks into the
    // submenu and back out of it, and the menu behind is still standing.
    await userEvent.keyboard('{ArrowLeft}')
    await expect.element(group).toHaveFocus()
    await expect
      .element(screen.getByRole('menuitem', { name: 'JSON · все правила' }))
      .not.toBeInTheDocument()
    expect(panels().all()).toHaveLength(1)
    await expect
      .element(hidden('Действия'))
      .toHaveAttribute('aria-expanded', 'true')

    // Choosing inside the group still reports the child's key.
    await group.click()
    await screen.getByRole('menuitem', { name: 'JSON · все правила' }).click()
    expect(screen.emitted('select')).toEqual([['json']])
  })

  it('keeps a pointer-opened group closed after ArrowLeft until new input', async () => {
    const screen = await renderMenu({
      items: [
        { key: 'open', label: 'Open' },
        {
          key: 'download',
          label: 'Download',
          children: [{ key: 'json', label: 'JSON' }],
        },
      ],
      label: 'Actions',
    })
    await screen.getByRole('button', { name: 'Actions' }).click()
    const group = screen.getByRole('menuitem', { name: 'Download' })
    const choice = screen.getByRole('menuitem', { name: 'JSON' })

    // A native click first moves the pointer over the trigger. Hold that hover
    // timer until the keyboard has closed the group, then run pending work.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await group.click()
      await userEvent.keyboard('{ArrowRight}')
      await expect.element(choice).toHaveFocus()
      await userEvent.keyboard('{ArrowLeft}')
      await expect.element(group).toHaveFocus()
      await expect.element(group).toHaveAttribute('aria-expanded', 'false')

      await vi.runOnlyPendingTimersAsync()

      await expect.element(choice).not.toBeInTheDocument()
      await expect.element(group).toHaveAttribute('aria-expanded', 'false')
      await expect
        .element(hidden('Actions'))
        .toHaveAttribute('aria-expanded', 'true')

      // A new keyboard command and a fresh hover can still reopen the group.
      await userEvent.keyboard('{ArrowRight}')
      await expect.element(choice).toHaveFocus()
      await userEvent.keyboard('{ArrowLeft}')
      await expect.element(group).toHaveFocus()
      await expect.element(choice).not.toBeInTheDocument()

      await screen.getByRole('menuitem', { name: 'Open', exact: true }).hover()
      await group.hover()
      await vi.runOnlyPendingTimersAsync()
      await expect.element(choice).toBeVisible()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps hover, disabled groups and reopening independent across groups', async () => {
    const screen = await renderMenu({
      items: [
        {
          key: 'files',
          label: 'Files',
          children: [{ key: 'json', label: 'JSON' }],
        },
        {
          key: 'routes',
          label: 'Routes',
          children: [{ key: 'bat', label: 'BAT' }],
        },
        {
          key: 'blocked',
          label: 'Unavailable',
          disabled: true,
          children: [{ key: 'blocked-child', label: 'Unavailable child' }],
        },
      ],
      label: 'Actions',
    })
    const trigger = screen.getByRole('button', { name: 'Actions' })
    const files = screen.getByRole('menuitem', { name: 'Files' })
    const routes = screen.getByRole('menuitem', { name: 'Routes' })
    await trigger.click()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await files.hover()
      await vi.runOnlyPendingTimersAsync()
      await expect
        .element(screen.getByRole('menuitem', { name: 'JSON' }))
        .toBeVisible()

      await routes.hover()
      await vi.runOnlyPendingTimersAsync()
      await expect
        .element(screen.getByRole('menuitem', { name: 'JSON' }))
        .not.toBeInTheDocument()
      await expect
        .element(screen.getByRole('menuitem', { name: 'BAT' }))
        .toBeVisible()

      await screen
        .getByRole('menuitem', { name: 'Unavailable', exact: true })
        .hover()
      await vi.runOnlyPendingTimersAsync()
      await expect
        .element(screen.getByRole('menuitem', { name: 'Unavailable child' }))
        .not.toBeInTheDocument()

      await routes.click()
      await userEvent.keyboard('{ArrowRight}')
      await expect
        .element(screen.getByRole('menuitem', { name: 'BAT' }))
        .toHaveFocus()
      await userEvent.keyboard('{Escape}')
      await expect.element(trigger).toHaveAttribute('aria-expanded', 'false')
      await vi.runOnlyPendingTimersAsync()
    } finally {
      vi.useRealTimers()
    }

    await trigger.click()
    await expect.element(panels().first()).toBeVisible()
    expect(panels().all()).toHaveLength(1)
    await routes.click()
    await expect
      .element(screen.getByRole('menuitem', { name: 'BAT' }))
      .toBeVisible()
  })

  // Escape is the keyboard's way out, and the way out has to land somewhere:
  // focus returns to the control that opened the panel rather than to the top
  // of the document.
  it('closes on Escape and hands focus back to its trigger', async () => {
    const screen = await renderMenu({
      items: [{ key: 'archive', label: 'В архив' }],
      label: 'Действия',
    })

    const trigger = screen.getByRole('button', { name: 'Действия' })
    await trigger.click()
    await expect.element(innermost()).toBeVisible()

    await userEvent.keyboard('{Escape}')

    await expect.element(trigger).toHaveAttribute('aria-expanded', 'false')
    await expect.element(trigger).toHaveFocus()
  })

  it('closes when a click lands outside it', async () => {
    // An open menu is modal, so the page behind it stops taking the pointer.
    // The dismissing click is forced for that reason: what it must not do is
    // activate the control underneath, and what it must do is close the panel.
    const Host = defineComponent({
      setup() {
        return () =>
          h('div', [
            h(RvMenu, {
              items: [{ key: 'archive', label: 'В архив' }] as MenuItem[],
              label: 'Действия',
            }),
            h('button', { type: 'button' }, 'Elsewhere'),
          ])
      },
    })
    const screen = await render(Host, { global: GLOBAL })

    const trigger = screen.getByRole('button', { name: 'Действия' })
    await trigger.click()
    await expect
      .element(hidden('Действия'))
      .toHaveAttribute('aria-expanded', 'true')

    await hidden('Elsewhere').click({ force: true })

    await expect.element(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  // A group boundary drawn only as a border is invisible to a screen reader,
  // which then hears a destructive item as one more of the same kind.
  it('announces a group boundary as a separator', async () => {
    const screen = await renderMenu({
      items: [
        { key: 'open', label: 'Открыть' },
        { key: 'delete', label: 'Удалить навсегда', separatorBefore: true },
      ],
      label: 'Действия',
    })

    await screen.getByRole('button', { name: 'Действия' }).click()

    await expect.element(innermost().getByRole('separator')).toBeInTheDocument()
    expect(innermost().getByRole('separator').elements()).toHaveLength(1)
  })
})

it.each([false, true])(
  'routes a menu link with a real router (grouped=%s)',
  async (grouped) => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/send/output-a', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    const children: MenuItem[] = [
      { key: 'send', label: 'Send to router', to: '/send/output-a' },
      {
        key: 'blocked',
        label: 'Unavailable output',
        to: '/send/output-b',
        disabled: true,
      },
      {
        key: 'download',
        label: 'Download file',
        href: '/file.txt',
        download: true,
      },
    ]
    const screen = await render(RvMenu, {
      props: {
        label: 'Actions',
        items: grouped
          ? [{ key: 'outputs', label: 'Outputs', children }]
          : children,
      },
      global: { plugins: [router], components: { NuxtLink: RouterLink } },
    })
    await screen.getByRole('button', { name: 'Actions' }).click()
    if (grouped)
      await screen
        .getByRole('menuitem', { name: 'Outputs', exact: true })
        .click()
    await expect
      .element(screen.getByRole('menuitem', { name: 'Unavailable output' }))
      .toHaveAttribute('data-disabled')
    await expect
      .element(screen.getByRole('menuitem', { name: 'Unavailable output' }))
      .not.toHaveAttribute('href')
    await screen
      .getByRole('menuitem', { name: 'Unavailable output' })
      .click({ force: true })
    expect(router.currentRoute.value.path).toBe('/')
    expect(screen.emitted('select')).toBeUndefined()
    await expect
      .element(screen.getByRole('menuitem', { name: 'Download file' }))
      .toHaveAttribute('download', '')
    await expect
      .element(screen.getByRole('menuitem', { name: 'Send to router' }))
      .toHaveAttribute('href', '/send/output-a')
    await screen.getByRole('menuitem', { name: 'Send to router' }).click()
    expect(router.currentRoute.value.path).toBe('/send/output-a')
  },
)

describe('RvMenu glyph column', () => {
  // A panel where some items carry a glyph and some do not keeps the column for
  // all of them, so the names start on one line whichever way an item is drawn.
  it('starts every name on one line when only some items have a glyph', async () => {
    const screen = await renderMenu({
      items: [
        { icon: 'edit', key: 'rename', label: 'Rename' },
        { key: 'detach', label: 'Remove from the category' },
        { icon: 'trash', key: 'remove', label: 'Delete the list' },
      ],
      label: 'Actions',
    })
    await screen.getByRole('button', { name: 'Actions' }).click()
    await expect.element(innermost()).toBeVisible()

    const lefts = screen
      .getByRole('menuitem')
      .elements()
      .map((item) => item.lastElementChild!.getBoundingClientRect().left)
    expect(lefts).toHaveLength(3)
    for (const left of lefts) expect(left).toBeCloseTo(lefts[0]!, 0)
  })

  // A panel with no glyph at all has nothing to line up with, so it keeps its
  // plain leading edge instead of a column of empty space.
  it('adds no column to a panel without glyphs', async () => {
    const screen = await renderMenu({
      items: [
        { key: 'auto', label: 'Follow the category' },
        { key: 'manual', label: 'Keep the current lists' },
      ],
      label: 'Future lists',
    })
    await screen.getByRole('button', { name: 'Future lists' }).click()
    await expect.element(innermost()).toBeVisible()
    // The label is the item's only child: no slot stands before it.
    for (const item of screen.getByRole('menuitem').elements())
      expect(item.children).toHaveLength(1)
  })
})
