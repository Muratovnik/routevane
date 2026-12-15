import { useEventListener } from '@vueuse/core'
import { nextTick, onScopeDispose, watch, type Ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'

import { profileHref } from '@/features/profiles/lib/profileHref'
import type { useProfiles } from '@/features/profiles/model/useProfiles'
import type { ProfileShelf } from '@/shared/api/profiles'

type Shelf = ReturnType<typeof useProfiles>
type Place = {
  entry: string | number
  shelf: ProfileShelf
  path: string
  offset: number
  rows: number
}

// Only the place the operator just left, never the cards or their old cursor.
// A fresh trip to "/" has a different history entry even though its URL matches.
let previous: Place | undefined

const entryKey = (): string | number | undefined => {
  const browser = window as Window & {
    navigation?: { currentEntry: NavigationHistoryEntry | null }
  }
  const key = browser.navigation?.currentEntry?.key
  if (key) return key
  // Older browsers still have the position Vue Router uses for Back/Forward.
  const state = window.history.state as { position?: unknown } | null
  return typeof state?.position === 'number' ? state.position : undefined
}

const offsetIn = (link: HTMLElement, main: HTMLElement): number =>
  link.getBoundingClientRect().top - main.getBoundingClientRect().top

const needsPage = (library: Shelf, place: Place): boolean => {
  const rows = library.rows.value
  if (rows.length !== place.rows) return rows.length < place.rows
  // A new profile can push the last visible row across a page boundary.
  // At that boundary only, allow one more page to find the displaced row.
  return !rows.some((card) => profileHref(card) === place.path)
}

const returnToLink = (link: HTMLAnchorElement, savedOffset: number): void => {
  const main = link.closest('main')
  if (!main) return
  const last = Math.max(0, main.clientHeight - link.offsetHeight)
  const offset = Math.min(last, Math.max(0, savedOffset))
  main.scrollTop += offsetIn(link, main) - offset
  link.focus({ preventScroll: true })
}

export const useShelfReturn = (
  library: Shelf,
  body: Readonly<Ref<HTMLTableSectionElement | null>>,
) => {
  const entry = entryKey()
  const place = previous?.entry === entry ? previous : undefined
  const linkFor = (path: string) =>
    body.value?.querySelector<HTMLAnchorElement>(
      `a[href="${CSS.escape(path)}"]`,
    )
  let pending = place !== undefined
  const cancel = (): void => {
    pending = false
  }

  // The route guard runs on departure. A modified click may open another
  // tab while this shelf stays exactly where it is.
  onBeforeRouteLeave((to) => {
    cancel()
    const link = linkFor(to.path)
    const main = link?.closest('main')
    if (entry === undefined || !link || !main) return
    previous = {
      entry,
      shelf: library.shelf.value,
      path: to.path,
      offset: offsetIn(link, main),
      rows: library.rows.value.length,
    }
  })

  if (place) {
    previous = undefined
    library.shelf.value = place.shelf
    watch(library.shelf, cancel, { flush: 'sync' })
    onBeforeRouteUpdate(cancel)
    onScopeDispose(cancel)
    useEventListener(['wheel', 'keydown', 'pointerdown'], cancel, {
      capture: true,
      passive: true,
    })
  }

  return async (): Promise<void> => {
    await library.initialize()
    if (!place || !pending) return
    // Ask only for the previously loaded depth, following today's cursors.
    // A failed page keeps its ordinary Retry action; never retry it here.
    const seen = new Set<string>()
    while (pending && needsPage(library, place)) {
      const cursor = library.nextCursor.value
      if (!cursor || seen.has(cursor)) break
      seen.add(cursor)
      const count = library.rows.value.length
      if (!(await library.loadMore()) || library.rows.value.length <= count)
        return
    }
    await nextTick()
    if (!pending) return
    pending = false
    const link = linkFor(place.path)
    if (link) returnToLink(link, place.offset)
  }
}
