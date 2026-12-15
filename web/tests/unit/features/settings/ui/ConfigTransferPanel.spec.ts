import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'

import { useLocale } from '@/shared/i18n/useLocale'

import ConfigTransferPanel from '@/features/settings/ui/ConfigTransferPanel.vue'

const GLOBAL = {
  stubs: { RvButton: true, RvDialog: true, RvStateNotice: true },
}

describe('ConfigTransferPanel', () => {
  beforeEach(() => {
    useLocale().setLocale('en')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    [
      'ru',
      'В текущем каталоге нет одного из сохранённых источников. Верните каталог с этим источником и скачайте конфигурацию ещё раз.',
    ],
    [
      'en',
      'The current catalog is missing a saved source. Restore a catalog that includes it and download the configuration again.',
    ],
  ] as const)(
    'explains a missing catalog source only on a confirmed download refusal in %s',
    async (language, explanation) => {
      const { setLocale, t } = useLocale()
      setLocale(language)
      const refusal = (status: number, code: string) =>
        new Response(
          JSON.stringify({
            error: 'hidden-server-detail',
            code,
            path: 'private-path',
          }),
          { status },
        )
      const missing = 'config_transfer_source_missing'
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(refusal(422, missing))
        .mockResolvedValueOnce(refusal(422, 'config_transfer_invalid_shape'))
        .mockResolvedValueOnce(refusal(500, missing))
      vi.stubGlobal('fetch', fetchMock)
      const screen = await render(ConfigTransferPanel)
      const download = screen.getByRole('button', {
        name: t('configTransfer.download'),
        exact: true,
      })
      await download.click()
      await expect
        .element(screen.getByText(explanation, { exact: true }), {
          timeout: 2000,
        })
        .toBeVisible()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      await download.click()
      const generic = screen.getByText(t('configTransfer.download.failed'), {
        exact: true,
      })
      await expect.element(generic).toBeVisible()
      await download.click()
      await expect.element(generic).toBeVisible()
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(document.body.textContent).not.toContain('hidden-server-detail')
      expect(document.body.textContent).not.toContain('private-path')
    },
  )

  it.each([
    ['ru', 'profiles', '200 профилей, включая архивные'],
    ['ru', 'devices', '200 подключений'],
    ['ru', 'outputs', '800 форматов всех профилей суммарно'],
    ['en', 'profiles', '200 profiles, including archived profiles'],
    ['en', 'devices', '200 connections'],
    ['en', 'outputs', '800 formats across all profiles'],
  ] as const)(
    'names the %s transfer limit for %s without exposing server detail',
    async (language, path, explanation) => {
      const { setLocale, t } = useLocale()
      setLocale(language)
      const refusal = (status: number) =>
        new Response(
          JSON.stringify({
            error: 'hidden-driver-detail',
            code: 'config_transfer_limit_exceeded',
            path,
          }),
          { status },
        )
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(refusal(422))
        .mockResolvedValueOnce(refusal(500))
      vi.stubGlobal('fetch', fetchMock)
      const screen = await render(ConfigTransferPanel)
      const download = screen.getByRole('button', {
        name: t('configTransfer.download'),
        exact: true,
      })
      await download.click()
      await expect
        .element(screen.getByText(explanation, { exact: false }))
        .toBeVisible()
      await download.click()
      await expect
        .element(
          screen.getByText(t('configTransfer.download.failed'), {
            exact: true,
          }),
        )
        .toBeVisible()
      await expect
        .element(screen.getByText(explanation, { exact: false }))
        .not.toBeInTheDocument()
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(document.body.textContent).not.toContain('hidden-driver-detail')
    },
  )

  it('states that transfer is for an empty installation', async () => {
    const screen = await render(ConfigTransferPanel, { global: GLOBAL })

    await expect
      .element(
        screen.getByText('Import works only in an empty installation.', {
          exact: false,
        }),
      )
      .toBeVisible()
    await expect
      .element(
        screen.getByText('current configuration will be replaced', {
          exact: false,
        }),
      )
      .not.toBeInTheDocument()
  })

  it('explains the omitted custom-source boundary in Russian', async () => {
    const locale = useLocale()
    locale.setLocale('ru')
    const screen = await render(ConfigTransferPanel, { global: GLOBAL })

    await expect
      .element(
        screen.getByText('адреса пользовательских источников', {
          exact: false,
        }),
      )
      .toBeVisible()
    await expect
      .element(screen.getByText('Не больше 96 МБ.', { exact: false }))
      .toBeVisible()
    expect(
      locale.t('configTransfer.warning.custom_sources_require_recreation'),
    ).toBe(
      'Пользовательские источники не входят в файл. После переноса добавьте их заново.',
    )
  })
})
