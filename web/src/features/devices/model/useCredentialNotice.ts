import type { CredentialCheck } from '@/shared/api/devices'
import { useLocale } from '@/shared/i18n/useLocale'
import { useNotify } from '@/shared/model/useNotify'

export const useCredentialNotice = () => {
  const { t, tor } = useLocale()
  const { notify } = useNotify()

  // Saving signed in with the password (ADR 0059). What that sign-in showed is
  // said once, after the fact that the password is kept.
  const announceCheck = (
    check: CredentialCheck | null,
    token: boolean,
    interfaceName: string,
  ): void => {
    if (check === null || check.result === 'not_applicable') {
      notify({
        title: t(token ? 'auth.token.saved' : 'devices.credential.saved'),
      })
      return
    }
    if (check.result === 'verified') {
      notify({
        title: t(
          token ? 'auth.token.verified' : 'devices.credential.check.verified',
        ),
        tone: 'ready',
      })
      return
    }
    if (check.result === 'interface_missing') {
      notify({
        title: t(token ? 'auth.token.saved' : 'devices.credential.saved'),
        body: t('devices.credential.check.interface', {
          name: interfaceName,
        }),
        tone: 'waiting',
      })
      return
    }
    notify({
      title: t(
        token ? 'auth.token.unverified' : 'devices.credential.check.unverified',
      ),
      body: tor(`error.${check.code}`, t('devices.credential.check.failed')),
      tone: 'waiting',
    })
  }

  return { announceCheck }
}
