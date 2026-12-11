import { computed, ref, watch, onScopeDispose } from 'vue'
import { setOutputReject } from '@/shared/api/outputs'

import { useOutputKeepAddresses } from '@/features/view-profile/model/useOutputKeepAddresses'
import { useOutputPrefix } from '@/features/view-profile/model/useOutputPrefix'

/** What one press of Save came to for the settings together. */
export type FormatSettingsOutcome = 'invalid' | 'unchanged' | 'saved' | 'failed'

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
  // Whether a write reached the server since the dialog was last read, so the
  // page can read the stored values again even when a later setting was refused.
  let wrote = false

  const reset = (): void => {
    generation += 1
    rejecting.value = false
    rejectError.value = false
    rejectDraft.value = new Set(stored().reject)
    savedReject = new Set(rejectDraft.value)
    prefix.reset()
    keepAddresses.reset()
    wrote = false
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
    if (prefixOutcome === 'saved') wrote = true
    const keepOutcome = await keepAddresses.save()
    if (keepOutcome === 'failed') return 'failed'
    if (keepOutcome === 'saved') wrote = true
    if (current !== generation || outputID() !== id) return 'failed'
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
        wrote = true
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

  /** Whether anything was written since the last call, then forgets it. */
  const takeWrote = (): boolean => {
    const result = wrote
    wrote = false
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
    takeWrote,
  }
}
