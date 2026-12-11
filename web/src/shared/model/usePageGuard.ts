import { onScopeDispose, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'

// The desktop shell has one boolean for the whole window. A child sheet
// finishing its write must not clear an enclosing editor's unsaved draft.
const pending = new Set<symbol>()
const useDesktopGuard = (protectedPage: () => boolean): void => {
  const bridge = window.routevaneDesktop
  if (!bridge?.setUnsavedComposition) return
  const owner = Symbol()
  const update = (active: boolean): void => {
    const wasPending = pending.size > 0
    if (active) pending.add(owner)
    else pending.delete(owner)
    const nowPending = pending.size > 0
    if (wasPending !== nowPending) bridge.setUnsavedComposition?.(nowPending)
  }
  watch(protectedPage, update, { immediate: true, flush: 'sync' })
  onScopeDispose(() => update(false))
}

// A fragment updates a selection inside the current page. Only a departure
// can destroy a draft or strand a write whose outcome the user needs to see.
export const usePageGuard = (
  busy: () => boolean,
  question?: () => string,
): (() => boolean) => {
  useDesktopGuard(() => busy() || Boolean(question?.()))
  const canLeave = (): boolean => {
    if (busy()) return false
    const message = question?.()
    return !message || window.confirm(message)
  }
  onBeforeRouteLeave(canLeave)
  onBeforeRouteUpdate((to, from) => to.path === from.path || canLeave())
  useEventListener('beforeunload', (event) => {
    if (!busy() && !question?.()) return
    event.preventDefault()
    event.returnValue = true
  })
  return canLeave
}
