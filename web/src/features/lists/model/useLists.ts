import { computed, ref } from 'vue'

import { failureKind, type FailureKind } from '@/shared/api/http'
import { isArchived } from '@/shared/api/profiles'
import {
  asListDetail,
  categoryInUse,
  createCategory,
  createCustomList,
  invalidateCatalogCache,
  libraryCapacity,
  loadCatalogCached,
  removeCategory,
  removeList,
  saveDefaultPriority,
  listInUse,
  updateCategory,
  type Catalog,
  type CategoryDetail,
  type CategoryLists,
  type LibraryCapacity,
  type ProfileReference,
  type ListDetail,
  type ListFreshness,
} from '@/shared/api/catalog'

export type LibraryState = 'loading' | 'ready' | 'failed'

/**
 * The write and the read that follows it have separate outcomes. A successful
 * write whose read failed is still committed, but the copy on screen cannot be
 * treated as current until the operator retries the read.
 */
export type LibraryWriteStatus = 'failed' | 'blocked' | 'saved' | 'stale'

export type LibraryWriteResult<T = void> = {
  refusal?: LibraryRefusal
  status: LibraryWriteStatus
  value?: T
}

/**
 * A profile standing in the way of a deletion. The refusal names it by title and
 * identity and says whether it is archived, because an archived profile cannot
 * be edited and so needs a different next step than a live one.
 */
export type HoldingProfile = {
  archived: boolean
  id: string
  title: string
}

const holdingProfile = (holder: ProfileReference): HoldingProfile => ({
  archived: isArchived(holder),
  id: holder.id,
  title: holder.title,
})

/**
 * What a write had to say when it did not go through. Only a validated
 * refusal names the profiles blocking deletion or the reached library limit.
 */
export type LibraryRefusal =
  | { kind: 'failed'; failure: FailureKind; profiles: [] }
  | { kind: 'capacity'; limit: LibraryCapacity; profiles: [] }
  | { kind: 'inUse'; profiles: HoldingProfile[] }

const writeRefusal = (reason: unknown): LibraryRefusal => {
  const limit = libraryCapacity(reason)
  return limit
    ? { kind: 'capacity', limit, profiles: [] }
    : { failure: failureKind(reason), kind: 'failed', profiles: [] }
}

/**
 * The library of lists and the categories that hold them (ADR 0029).
 *
 * Every write here is followed by a re-read while the mutation guard is held:
 * this screen is the one place those objects are curated, and the copy it shows
 * has to be the copy it just wrote. When that read is unavailable, the previous
 * verified copy stays visible and is marked stale until a GET-only retry lands.
 * The cached catalog is dropped with each write, so a composing screen returning
 * to focus reads the same thing.
 */
// A write the screen words itself, such as a new list or the default order,
// does not set the library's refusal; the result still says whether the service
// answered, so the screen can say what to do next.
const failedWrite = (reason: unknown): LibraryWriteResult<never> => ({
  refusal: writeRefusal(reason),
  status: 'failed',
})

export const useLists = () => {
  const catalog = ref<Catalog | null>(null)
  const state = ref<LibraryState>('loading')
  // Why the first read failed, for the words the screen says about it.
  const failure = ref<FailureKind>('unreachable')
  const mutating = ref(false)
  const refreshing = ref(false)
  const busy = computed(() => mutating.value || refreshing.value)
  const stale = ref(false)
  const refusal = ref<LibraryRefusal | null>(null)

  const lists = computed<ListDetail[]>(() => catalog.value?.listDetails ?? [])
  const categories = computed<CategoryDetail[]>(
    () => catalog.value?.categories ?? [],
  )
  const defaultPriority = computed<string[]>(() => {
    const listIDs = lists.value.map((list) => list.id)
    const available = new Set(listIDs)
    const saved = (catalog.value?.defaultPriority ?? []).filter((id) =>
      available.has(id),
    )
    const included = new Set(saved)
    return [...saved, ...listIDs.filter((id) => !included.has(id))]
  })

  const initialize = async (): Promise<void> => {
    if (busy.value) return
    state.value = 'loading'
    refreshing.value = true
    try {
      invalidateCatalogCache()
      catalog.value = await loadCatalogCached()
      stale.value = false
      state.value = 'ready'
    } catch (reason) {
      failure.value = failureKind(reason)
      state.value = 'failed'
    } finally {
      refreshing.value = false
    }
  }

  const clearRefusal = (): void => {
    refusal.value = null
  }

  /**
   * Creation already returns the complete list identity. Add that authoritative
   * record to the visible catalog instead of blanking the library for a GET.
   * The API helper invalidates the shared cache, so another screen still reads
   * the server rather than this local projection.
   */
  const addCustomList = async (
    title: string,
    domains: string[],
    urls: string[] = [],
  ): Promise<LibraryWriteResult<ListDetail>> => {
    if (busy.value || stale.value) return { status: 'blocked' }
    mutating.value = true
    refusal.value = null
    try {
      const detail = asListDetail(await createCustomList(title, domains, urls))
      const current = catalog.value
      if (current !== null) {
        const details = new Map(
          [...current.listDetails, detail].map((list) => [list.id, list]),
        )
        // The server appends ids missing from the saved preference in
        // canonical list-id order. Keep the saved basis untouched and sort
        // only the live collection, so several unsaved creations produce the
        // same merged order without a corrective refresh.
        const listIDs = [...current.lists, detail.id].sort()
        catalog.value = {
          ...current,
          listDetails: listIDs
            .map((id) => details.get(id))
            .filter((list): list is ListDetail => list !== undefined),
          lists: listIDs,
        }
      }
      return { status: 'saved', value: detail }
    } catch (reason) {
      return failedWrite(reason)
    } finally {
      mutating.value = false
    }
  }

  /** A renamed custom list is equally authoritative and needs no catalog flash. */
  const acceptUpdatedList = (detail: ListDetail): void => {
    const current = catalog.value
    if (current === null) return
    catalog.value = {
      ...current,
      listDetails: current.listDetails.map((list) =>
        list.id === detail.id
          ? {
              ...list,
              ...detail,
              categories: list.categories,
              sourceCount: list.sourceCount,
              sources: list.sources,
            }
          : list,
      ),
    }
  }

  /** A read made in a list's card is the same fact the catalog would answer. */
  const acceptFreshness = (listID: string, freshness: ListFreshness): void => {
    const current = catalog.value
    if (current === null) return
    catalog.value = {
      ...current,
      listDetails: current.listDetails.map((list) =>
        list.id === listID ? { ...list, freshness } : list,
      ),
    }
  }

  /**
   * Global priority is library state, not profile state. Saving replaces only the
   * catalog's complete default permutation; existing routes are never written.
   */
  const setDefaultPriority = async (
    priority: string[],
  ): Promise<LibraryWriteResult<string[]>> => {
    if (busy.value || stale.value) return { status: 'blocked' }
    mutating.value = true
    refusal.value = null
    try {
      const saved = await saveDefaultPriority(priority)
      const current = catalog.value
      if (current !== null)
        catalog.value = { ...current, defaultPriority: saved }
      return { status: 'saved', value: saved }
    } catch (reason) {
      return failedWrite(reason)
    } finally {
      mutating.value = false
    }
  }

  /**
   * One write, then the read that proves it. A refusal leaves the catalog
   * alone and states itself; a re-read that fails after a write that did land
   * keeps the copy on screen rather than reporting the committed change as one
   * that did not happen.
   */
  type WriteKind = 'membership' | 'independent'

  const readCatalog = async (): Promise<void> => {
    invalidateCatalogCache()
    catalog.value = await loadCatalogCached()
    stale.value = false
    state.value = 'ready'
  }

  const write = async <T>(
    mutate: () => Promise<T>,
    refused: (reason: unknown) => ProfileReference[] | null,
    kind: WriteKind = 'independent',
  ): Promise<LibraryWriteResult<T>> => {
    // A membership edit states the whole membership. Rebuilding it from an
    // old copy would silently overwrite an edit made by the successful write,
    // so it remains unavailable until a fresh catalog is read. Independent
    // endpoint writes (rename/remove/create) do not derive that membership and
    // can still be offered, but every write remains serialized here.
    if (busy.value || (stale.value && kind === 'membership'))
      return { status: 'blocked' }

    mutating.value = true
    refusal.value = null
    let value: T
    try {
      value = await mutate()
    } catch (reason) {
      let holders: ProfileReference[] | null
      try {
        holders = refused(reason)
      } catch {
        // A malformed refusal payload is still a write failure; it must not
        // strand the mutation guard or make a failed request look committed.
        holders = null
      }
      const nextRefusal: LibraryRefusal =
        holders === null
          ? writeRefusal(reason)
          : { kind: 'inUse', profiles: holders.map(holdingProfile) }
      refusal.value = nextRefusal
      mutating.value = false
      return { refusal: nextRefusal, status: 'failed' }
    }

    // Keep mutating=true through this read. In particular, a second click while
    // the GET is in flight cannot send the same POST/PATCH/DELETE again.
    try {
      await readCatalog()
      return { status: 'saved', value }
    } catch {
      // The mutation landed. Keep the last verified copy visible and make the
      // distinction explicit; refresh() below is GET-only recovery.
      stale.value = true
      state.value = catalog.value === null ? 'failed' : 'ready'
      return { status: 'stale', value }
    } finally {
      mutating.value = false
    }
  }

  /**
   * Re-read the catalog without repeating the preceding mutation. A retry that
   * races another retry is ignored, and all controls remain guarded until it
   * settles so two reads cannot reorder the visible catalog.
   */
  const refresh = async (): Promise<boolean> => {
    if (busy.value) return false
    refreshing.value = true
    try {
      await readCatalog()
      return true
    } catch (reason) {
      // Keep the old verified copy and its stale marker. The next retry remains
      // a GET and can recover without inviting the operator to resubmit a write.
      failure.value = failureKind(reason)
      stale.value = catalog.value !== null
      state.value = catalog.value === null ? 'failed' : 'ready'
      return false
    } finally {
      refreshing.value = false
    }
  }

  // A created category has to be the one on screen, so its identity travels
  // back to the caller rather than being looked up again.
  const addCategory = (
    title: string,
  ): Promise<LibraryWriteResult<CategoryDetail>> =>
    write(() => createCategory(title), categoryInUse, 'independent')

  const renameCategory = (
    categoryID: string,
    title: string,
  ): Promise<LibraryWriteResult<CategoryDetail>> =>
    write(
      () => updateCategory(categoryID, { title }),
      categoryInUse,
      'independent',
    )

  // The server works the overlay out itself, so a membership edit states the
  // whole membership the operator wants rather than the one list that moved.
  const addList = (
    category: CategoryDetail,
    listID: string,
  ): Promise<LibraryWriteResult<CategoryDetail>> =>
    write(
      () =>
        updateCategory(category.id, {
          lists: [...category.lists, listID],
        }),
      categoryInUse,
      'membership',
    )

  const detachList = (
    category: CategoryDetail,
    listID: string,
  ): Promise<LibraryWriteResult<CategoryDetail>> =>
    write(
      () =>
        updateCategory(category.id, {
          lists: category.lists.filter((id) => id !== listID),
        }),
      categoryInUse,
      'membership',
    )

  const deleteCategory = (
    categoryID: string,
    lists: CategoryLists,
  ): Promise<LibraryWriteResult> =>
    write(() => removeCategory(categoryID, lists), categoryInUse)

  const deleteList = (listID: string): Promise<LibraryWriteResult> =>
    write(() => removeList(listID), listInUse)

  return {
    acceptFreshness,
    acceptUpdatedList,
    addCategory,
    addCustomList,
    addList,
    busy,
    categories,
    clearRefusal,
    defaultPriority,
    deleteCategory,
    deleteList,
    detachList,
    failure,
    initialize,
    mutating,
    refresh,
    refusal,
    renameCategory,
    refreshing,
    lists,
    setDefaultPriority,
    stale,
    state,
  }
}
