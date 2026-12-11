import { computed, ref, watch, onScopeDispose } from 'vue'
import { setOutputReject, type OutputCard } from '@/shared/api/outputs'

import { useOutputKeepAddresses } from '@/features/view-profile/model/useOutputKeepAddresses'
import { useOutputPrefix } from '@/features/view-profile/model/useOutputPrefix'

/** What one press of Save came to for the settings together. */
export type FormatSettingsOutcome = 'invalid' | 'unchanged' | 'saved' | 'failed'

export type SavedFormatSettings = Pick<OutputCard, 'id'> &
  Partial<
    Pick<OutputCard, 'fqdnGroupPrefix' | 'keepAddresses' | 'fqdnRejectLists'>
  >

/**
 * The settings of one format as one draft with one Save. Save writes what
 * changed, a setting at a time, and stops at the first the server refuses: what
 * was already written stays written, the refused draft stays on screen, and the
 * next Save sends only what is still different.
 */
export const useFormatSettings = (
  outputID: () => string,
  stored: () => { keepAddresses: boolean; prefix: string; reject?: string[] },
) => {
  const prefix = useOutputPrefix(outputID, () => stored().prefix)
  const keepAddresses = useOutputKeepAddresses(
    outputID,
    () => stored().keepAddresses,
  )
  const rejectDraft = ref(new Set(stored().reject))
  let savedReject = new Set(rejectDraft.value)
  let generation = 0
  const rejecting = ref(false)
  const rejectError = ref(false)
  const toggleReject = (id: string, value: boolean) => {
    if (value) rejectDraft.value.add(id)
    else rejectDraft.value.delete(id)
  }
  const saving = computed(
    () =>
      rejecting.value ||
      prefix.state.value === 'saving' ||
      keepAddresses.state.value === 'saving',
  )
  // A later refusal must not hide earlier writes or commit the refused draft.
  let confirmed: SavedFormatSettings | null = null

  const reset = (): void => {
    generation += 1
    rejecting.value = false
    rejectError.value = false
    rejectDraft.value = new Set(stored().reject)
    savedReject = new Set(rejectDraft.value)
    prefix.reset()
    keepAddresses.reset()
    confirmed = null
  }

  watch(outputID, reset)
  onScopeDispose(() => {
    generation += 1
  })
  const save = async (): Promise<FormatSettingsOutcome> => {
    if (saving.value) return 'failed'
    const current = generation
    const id = outputID()
    const prefixOutcome = await prefix.save()
    if (prefixOutcome === 'invalid' || prefixOutcome === 'failed')
      return prefixOutcome
    if (current !== generation || outputID() !== id) return 'failed'
    if (prefixOutcome === 'saved')
      confirmed = { id, fqdnGroupPrefix: prefix.saved.value }
    const keepOutcome = await keepAddresses.save()
    if (keepOutcome === 'failed') return 'failed'
    if (current !== generation || outputID() !== id) return 'failed'
    if (keepOutcome === 'saved')
      confirmed = { ...confirmed, id, keepAddresses: keepAddresses.saved.value }
    rejectError.value = false
    let changed = false
    try {
      for (const key of new Set([...savedReject, ...rejectDraft.value])) {
        const enabled = rejectDraft.value.has(key)
        if (enabled === savedReject.has(key)) continue
        rejecting.value = true
        const { output } = await setOutputReject(id, key, enabled)
        if (current !== generation || outputID() !== id) return 'failed'
        if (Boolean(output.fqdnRejectLists?.includes(key)) !== enabled) {
          rejectError.value = true
          return 'failed'
        }
        if (enabled) savedReject.add(key)
        else savedReject.delete(key)
        confirmed = { ...confirmed, id, fqdnRejectLists: [...savedReject] }
        changed = true
      }
    } catch {
      if (current === generation) rejectError.value = true
      return 'failed'
    } finally {
      if (current === generation) rejecting.value = false
    }
    return changed || prefixOutcome === 'saved' || keepOutcome === 'saved'
      ? 'saved'
      : 'unchanged'
  }

  const takeSaved = (): SavedFormatSettings | null => {
    const result = confirmed
    confirmed = null
    return result
  }
  return {
    rejectDraft,
    toggleReject,
    rejectError,
    keepAddresses,
    prefix,
    reset,
    save,
    saving,
    takeSaved,
  }
}
