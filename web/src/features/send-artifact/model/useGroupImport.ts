import { ref } from 'vue'
import { importRouterGroup } from '@/shared/api/catalog'
import type { RouterGroup } from '@/shared/api/deploy'
import { RoutevaneAPIError } from '@/shared/api/http'

// The same manual group on the same router and interface maps to one list
// across a retry or a new comparison. A changed snapshot requires review.
// Credentials never enter the identifier or browser storage.
const groupKey = async (output: string, device: string, group: RouterGroup) => {
  const identity = JSON.stringify([output, device, group.interface, group.name])
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(identity),
  )
  return Array.from(new Uint8Array(digest, 0, 16), (value) =>
    value.toString(16).padStart(2, '0'),
  ).join('')
}

export const useGroupImport = (
  outputID: () => string,
  destination: () => string,
  device: () => string,
) => {
  const states = ref(
    new Map<string, 'saving' | 'failed' | 'saved' | 'conflict'>(),
  )
  const canImport = (group: RouterGroup) =>
    Boolean(
      outputID() &&
      group.interface &&
      group.interface === destination() &&
      !group.ambiguous &&
      !group.excluded &&
      !group.gateway &&
      group.auto &&
      group.entries.length > 0 &&
      group.entries.length <= 1024,
    )
  const transfer = async (group: RouterGroup) => {
    if (
      !canImport(group) ||
      ['saved', 'saving', 'conflict'].includes(
        states.value.get(group.name) ?? '',
      )
    )
      return false
    states.value.set(group.name, 'saving')
    try {
      const id = outputID()
      const requestID = await groupKey(id, device(), group)
      const title = group.description.trim() || group.name
      await importRouterGroup(id, requestID, title, group.entries, group.reject)
      states.value.set(group.name, 'saved')
      return true
    } catch (error) {
      states.value.set(
        group.name,
        error instanceof RoutevaneAPIError && error.status === 409
          ? 'conflict'
          : 'failed',
      )
      return false
    }
  }
  return { states, canImport, transfer }
}
