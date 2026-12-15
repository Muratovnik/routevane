import type { LibraryCapacity } from '@/shared/api/catalog'
import { useLocale } from '@/shared/i18n/useLocale'

export const useLibraryCapacityLabel = () => {
  const { t, formatNumber } = useLocale()
  return ({ resource, projected, maximum }: LibraryCapacity): string =>
    t(`library.capacity.${resource}`, {
      count: formatNumber(projected),
      max: formatNumber(maximum),
    })
}
