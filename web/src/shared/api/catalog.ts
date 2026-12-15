import * as v from 'valibot'
import { normalizeDomain } from '@/shared/lib/destinationList'
import { listChanges } from '@/shared/lib/listChanges'

import {
  acknowledged,
  count,
  decode,
  type Decoder,
  fields,
  getJSON,
  optionalCount,
  optionalFlag,
  optionalText,
  optionalTimestamp,
  postJSON,
  postNoContent,
  RoutevaneAPIError,
  text,
  texts,
} from './http'

export type ListDomain = {
  value: string
  includeSubdomains: boolean
}

export type ListSource = {
  id: string
  type: 'dns' | 'http'
}

// When a list's automatic sources were last read and what that read changed.
// `none` is a list with no enabled source; `never` one whose sources were never
// read; `failed` one whose latest read failed; `stale` one whose material is
// past its validity. `added` and `removed` count what the latest successful read
// brought and withdrew.
export type ListFreshnessState = 'none' | 'never' | 'failed' | 'stale' | 'fresh'

export type ListFreshness = {
  state: ListFreshnessState
  // An ISO timestamp, empty when no source was ever read.
  lastReadAt: string
  added: number
  removed: number
}

export type ListDetail = {
  id: string
  title: string
  // Every catalog grouping that names this list. A list belongs to as
  // many as fit it, so this is a set rather than one label.
  categories: string[]
  // Optional for compatibility with a service binary built before catalog
  // details were exposed. loadCatalog normalizes both fields for current data.
  domains?: ListDomain[]
  sources?: ListSource[]
  sourceCount?: number
  // An operator-defined list. Its domains belong to the list itself and
  // are editable, unlike a shipped catalog entry.
  custom?: boolean
  // Absent from a list with no automatic source and from an older server.
  freshness?: ListFreshness
}

export type ListSourcePreview = {
  id: string
  type: 'dns' | 'http'
  status: 'ready' | 'failed'
  errorCode?: string
  domains: string[]
  domainCount: number
  addressCount: number
  prefixCount: number
  skippedCount: number
}

export type ListPreview = {
  listID: string
  sources: ListSourcePreview[]
  domains: string[]
  domainCount: number
  addressCount: number
  prefixCount: number
  skippedCount: number
}

// A grouping of lists. It owns no data of its own: a profile that references
// it follows whatever the category currently carries.
//
// `custom` says who owns it (ADR 0028). A catalog category keeps the title the
// catalog gave it and cannot be removed; one the operator created can be
// renamed and removed. The server states it on every category, so the surface
// never has to guess which controls a category may be offered.
export type CategoryDetail = {
  id: string
  title: string
  lists: string[]
  custom: boolean
}

// What a category edit states. An absent field and an empty one are different
// requests: omitting `lists` leaves the membership alone, while an empty
// array clears it.
export type CategoryEdit = {
  title?: string
  lists?: string[]
}

// A profile named by a refusal — its identity, the words the operator gave it and
// the moment it was archived, empty while it is live. The refusal carries the
// archived state because an archived profile cannot be edited and so needs a
// different next step than a live one; no second read of the profile is needed.
export type ProfileReference = {
  archivedAt: string
  id: string
  title: string
}

// A target describes itself: what the operator calls it and what kind of file it
// receives. The screen never keeps its own list of device names or file types,
// so a target added to the catalog is named correctly without a UI change.
//
// The catalog states its own words first. An English rendition is optional per
// entry, so a device the catalog names only once still reads correctly in both
// locales rather than being hidden or half-translated.
export type TargetOption = {
  id: string
  title: string
  titleEn: string
  consumers?: string
  consumersEn?: string
  kind: 'router' | 'app'
  formatKey: string
  rendererID: string
  fileExtension: string
  manualInstallationHint: string
  manualInstallationHintEn: string
  // What the operator does with the file, one entry per step and without
  // numbers: the screen numbers the list. A target that gives one sentence has
  // one step; an English rendition is empty when the catalog has none.
  manualInstallationSteps: string[]
  manualInstallationStepsEn: string[]
}

// One rule for every surface that prints a device or format name: the English
// rendition when the operator reads English and the catalog supplied one, the
// catalog's own words otherwise. The fallback carries a stored title for an
// output whose target has since left the catalog.
export const localizedTargetTitle = (
  target: Pick<TargetOption, 'title' | 'titleEn'> | null | undefined,
  locale: string,
  fallback = '',
): string => {
  if (target === null || target === undefined) return fallback
  if (locale === 'en' && target.titleEn !== '') return target.titleEn
  return target.title === '' ? fallback : target.title
}

export const localizedConsumers = (
  target: TargetOption | null | undefined,
  locale: string,
): string => (locale === 'en' && target?.consumersEn) || target?.consumers || ''

// The steps the operator reads: the English rendition when English is read and
// the catalog has one, the catalog's own steps otherwise.
export const localizedInstallationSteps = (
  target:
    | Pick<
        TargetOption,
        'manualInstallationSteps' | 'manualInstallationStepsEn'
      >
    | null
    | undefined,
  locale: string,
): string[] => {
  if (target === null || target === undefined) return []
  if (locale === 'en' && target.manualInstallationStepsEn.length > 0)
    return target.manualInstallationStepsEn
  return target.manualInstallationSteps
}

export type Catalog = {
  lists: string[]
  listDetails: ListDetail[]
  categories: CategoryDetail[]
  targets: TargetOption[]
  // Older binaries may omit the field; current servers always state the
  // complete library-wide order beside the list collection.
  defaultPriority?: string[]
}

export const loadCatalog = async (): Promise<Catalog> => {
  const [lists, targets] = await Promise.all([
    getJSON('/v1/lists', parseLists),
    getJSON('/v1/targets', parseTargets),
  ])
  return { ...lists, targets }
}

// saveDefaultPriority sends one complete list permutation and reads the
// server's normalized order back. Validation of membership and transactionality
// belongs to the application boundary, not this shared transport helper.
export const saveDefaultPriority = async (
  priority: string[],
): Promise<string[]> => {
  const saved = await postJSON(
    '/v1/lists/priority',
    { default_priority: priority },
    parseDefaultPriority,
  )
  invalidateCatalogCache()
  return saved
}

// Alias kept for callers that name the operation after the HTTP verb.
export const setDefaultPriority = saveDefaultPriority

// The catalog changes only when this tab writes a custom list or the
// process restarts, so one session-scoped copy saves a network round trip on
// every list open. Writes below invalidate it; a failure is never cached.
let cachedCatalog: Catalog | null = null
let catalogGeneration = 0

export const loadCatalogCached = async (): Promise<Catalog> => {
  if (cachedCatalog !== null) return cachedCatalog
  const generation = catalogGeneration
  const catalog = await loadCatalog()
  if (generation !== catalogGeneration) return loadCatalogCached()
  cachedCatalog = catalog
  return catalog
}

export const invalidateCatalogCache = (): void => {
  catalogGeneration += 1
  cachedCatalog = null
}

const importPreviewSchema = fields({
  values: texts,
  skipped: count,
  duplicates: count,
  refused: v.record(v.string(), count),
})
export type ImportPreview = v.InferOutput<typeof importPreviewSchema>
export const inspectListSource = (url: string): Promise<ImportPreview> =>
  postJSON('/v1/lists/inspect', { url }, decode(importPreviewSchema))

export type CustomListRecord = {
  sourceCount?: number
  id: string
  title: string
  domains: string[]
}

// asListDetail is the catalog shape of a just-written custom list, so a
// screen can extend its loaded catalog without re-reading the collection.
export const asListDetail = (record: CustomListRecord): ListDetail => ({
  id: record.id,
  title: record.title,
  categories: [],
  domains: record.domains
    .filter((value) => normalizeDomain(value) !== null)
    .map((value) => ({
      value,
      includeSubdomains: true,
    })),
  sources: [],
  sourceCount: record.sourceCount ?? 0,
  custom: true,
})

export const createCustomList = async (
  title: string,
  domains: string[],
  urls: string[] = [],
): Promise<CustomListRecord> => {
  const record = await postJSON(
    '/v1/lists',
    { title, domains, ...(urls.length > 0 ? { urls } : {}) },
    parseCustomListEnvelope,
  )
  invalidateCatalogCache()
  return record
}

export const importRouterGroup = async (
  outputID: string,
  requestID: string,
  title: string,
  entries: string[],
  reject: boolean,
): Promise<CustomListRecord> => {
  const record = await postJSON(
    '/v1/outputs/' + outputID + '/import-fqdn-group',
    { request_id: requestID, title, entries, reject },
    parseCustomListEnvelope,
  )
  invalidateCatalogCache()
  return record
}

export const updateCustomList = async (
  listID: string,
  title: string,
  domains?: string[],
): Promise<CustomListRecord> => {
  const record = await postJSON(
    `/v1/lists/${encodeURIComponent(listID)}/update`,
    { title, domains },
    parseCustomListEnvelope,
  )
  invalidateCatalogCache()
  await listChanges.trigger({ listID, observed: false })
  return record
}

/**
 * Categories the operator owns over the catalog seed (ADR 0028).
 *
 * Every reader of membership sees the merged result, so a write here reaches
 * every profile that names the category on its next rebuild. That is the
 * whole point of a category, and it is why each of these invalidates the
 * cached catalog: the next screen to ask must not be handed the membership
 * from before the edit.
 */
export const createCategory = async (
  title: string,
  lists?: string[],
): Promise<CategoryDetail> => {
  const category = await postJSON(
    '/v1/categories',
    lists === undefined ? { title } : { lists: lists, title },
    parseCategoryEnvelope,
  )
  invalidateCatalogCache()
  return category
}

// `lists` is the whole membership the operator wants, not a delta: the
// server works out the overlay against the catalog seed itself. The body
// therefore carries only what the caller actually stated, because a field left
// out means "leave this alone" and an empty array means "make it empty".
export const updateCategory = async (
  categoryID: string,
  edit: CategoryEdit,
): Promise<CategoryDetail> => {
  const body: Record<string, unknown> = {}
  if (edit.title !== undefined) body.title = edit.title
  if (edit.lists !== undefined) body.lists = edit.lists
  const category = await postJSON(
    `/v1/categories/${encodeURIComponent(categoryID)}/update`,
    body,
    parseCategoryEnvelope,
  )
  invalidateCatalogCache()
  return category
}

// What becomes of the lists a deleted category held. The two answers are the
// whole question the operator is asked (ADR 0029), so the request states one of
// them rather than letting either be the silent default.
export type CategoryLists = 'detach' | 'delete'

// Answers with nothing but its status: the category is gone, or it is refused
// and nothing changed. A route still naming it is one of those refusals, and
// `categoryInUse` reads which profiles they are.
export const removeCategory = async (
  categoryID: string,
  lists: CategoryLists,
): Promise<void> => {
  await postNoContent(
    `/v1/categories/${encodeURIComponent(categoryID)}/remove`,
    { lists },
  )
  invalidateCatalogCache()
}

// A list the operator removed, catalog-seeded or their own. The same shape of
// refusal guards it: a route naming the list directly keeps it.
export const removeList = async (listID: string): Promise<void> => {
  await postNoContent(`/v1/lists/${encodeURIComponent(listID)}/remove`, {})
  invalidateCatalogCache()
}

// The refusals that carry objects rather than a message: a category or a list a
// route still names is kept, and the reply names those routes so the screen can
// say which ones stand in the way. Anything else — another status, another
// shape — is not that refusal and answers null.
export const categoryInUse = (reason: unknown): ProfileReference[] | null =>
  refusedBy(reason, parseCategoryInUse)

export const listInUse = (reason: unknown): ProfileReference[] | null =>
  refusedBy(reason, parseListInUse)

const capacitySchema = v.pipe(
  fields({
    error: text,
    code: v.literal('library_capacity_limit'),
    resource: v.picklist([
      'memberships',
      'verdicts',
      'list_verdicts',
      'disabled_sources',
      'removals',
    ]),
    projected: count,
    maximum: count,
  }),
  v.check(({ projected, maximum }) => projected > maximum),
  v.transform(({ resource, projected, maximum }) => ({
    resource,
    projected,
    maximum,
  })),
)

export type LibraryCapacity = v.InferOutput<typeof capacitySchema>
const readCapacity = decode(capacitySchema)

export const libraryCapacity = (reason: unknown): LibraryCapacity | null =>
  reason instanceof RoutevaneAPIError && reason.status === 422
    ? readCapacity(reason.payload)
    : null

const refusedBy = (
  reason: unknown,
  read: Decoder<ProfileReference[]>,
): ProfileReference[] | null => {
  if (!(reason instanceof RoutevaneAPIError) || reason.status !== 409)
    return null
  return read(reason.payload)
}

// The list card's one table: every destination the list stands for — a
// domain, an address or a network — each with its origin and the operator's
// switch, plus the automatic sources with their switches. It is the same
// material the next build reads.
export type ListContentsKind = 'domain' | 'ip' | 'prefix'

export type ListContentsRow = {
  value: string
  kind: ListContentsKind
  origin: string
  enabled: boolean
  missing: boolean
  // The value belongs to the list's own definition rather than to a verdict:
  // switching it off records an exclude, never the removal of an include.
  definition: boolean
}

export type ListContentsSource = {
  id: string
  type: 'dns' | 'http'
  custom: boolean
  enabled: boolean
  url: string
  state?: 'unread' | 'ready' | 'stale' | 'failed' | 'disabled'
  // ISO timestamps, empty when the source never succeeded or never failed.
  lastSuccessAt: string
  lastFailureAt: string
  // The code of the latest failure, empty when there was none.
  lastError: string
}

export type ListContents = {
  listID: string
  rows: ListContentsRow[]
  sources: ListContentsSource[]
  observed: boolean
  // Null from a server that does not report it.
  freshness: ListFreshness | null
}

export type DomainVerdict = 'include' | 'exclude' | 'auto'

export const loadListContents = (listID: string): Promise<ListContents> =>
  getJSON(`/v1/lists/${encodeURIComponent(listID)}/contents`, parseListContents)

export type ListRefresh = {
  skippedEntries: number
  failedRuns: number
  // What this read brought and withdrew; both zero when no source was read.
  added: number
  removed: number
}

export const refreshList = async (listID: string): Promise<ListRefresh> => {
  try {
    return await postJSON(
      `/v1/lists/${encodeURIComponent(listID)}/refresh`,
      {},
      parseListRefresh,
    )
  } finally {
    // A failed cycle can still commit another source's successful material.
    // This event marks an attempted read, not a claim of complete coverage.
    await listChanges.trigger({ listID, observed: true })
  }
}

export const setListSourceEnabled = async (
  listID: string,
  sourceID: string,
  enabled: boolean,
): Promise<ListContents> => {
  const result = await postJSON(
    `/v1/lists/${encodeURIComponent(listID)}/sources/${encodeURIComponent(sourceID)}/update`,
    { enabled },
    parseListContents,
  )
  await listChanges.trigger({ listID, observed: false })
  return result
}

export const addListSource = async (
  listID: string,
  url: string,
  format: string,
): Promise<void> => {
  await postJSON(
    `/v1/lists/${encodeURIComponent(listID)}/sources`,
    { format, url },
    parseAcknowledgement,
  )
  await listChanges.trigger({ listID, observed: false })
}

export const removeListSource = async (
  listID: string,
  sourceID: string,
): Promise<ListContents> => {
  const result = await postJSON(
    `/v1/lists/${encodeURIComponent(listID)}/sources/${encodeURIComponent(sourceID)}/remove`,
    {},
    parseListContents,
  )
  await listChanges.trigger({ listID, observed: false })
  return result
}

// One verdict, many values: the endpoint takes a batch so a pasted list or an
// imported routes file is one decision rather than a request per line. The
// server refuses the whole batch when a single value is malformed, which is why
// the caller validates before it sends.
export const setListValues = async (
  listID: string,
  values: string[],
  verdict: DomainVerdict,
): Promise<ListContents> => {
  const result = await postJSON(
    `/v1/lists/${encodeURIComponent(listID)}/domains`,
    { values, verdict },
    parseListContents,
  )
  await listChanges.trigger({ listID, observed: false })
  return result
}

export const previewList = async (listID: string): Promise<ListPreview> =>
  postJSON(
    `/v1/lists/${encodeURIComponent(listID)}/preview`,
    {},
    parseListPreview,
  )

// A source states which of the two kinds it is. Anything else is a source this
// build does not know how to read, not a source to guess at.
const sourceType = v.picklist(['dns', 'http'])

const contentsRowSchema = fields({
  value: text,
  kind: v.picklist(['domain', 'ip', 'prefix']),
  origin: optionalText,
  enabled: optionalFlag,
  missing: optionalFlag,
  definition: optionalFlag,
})

const contentsSourceSchema = fields({
  id: text,
  type: sourceType,
  custom: optionalFlag,
  enabled: optionalFlag,
  url: optionalText,
  state: v.optional(
    v.picklist(['unread', 'ready', 'stale', 'failed', 'disabled']),
  ),
  last_success_at: optionalTimestamp,
  last_failure_at: optionalTimestamp,
  last_error: optionalText,
})

// A state outside the five is a server this build does not understand, so the
// list reads as having no freshness rather than a guessed one.
const freshnessSchema = v.pipe(
  fields({
    state: v.picklist(['none', 'never', 'failed', 'stale', 'fresh']),
    last_read_at: optionalTimestamp,
    added: optionalCount,
    removed: optionalCount,
  }),
  v.transform((freshness): ListFreshness => ({
    state: freshness.state,
    lastReadAt: freshness.last_read_at,
    added: freshness.added,
    removed: freshness.removed,
  })),
)
const optionalFreshness = v.fallback(v.optional(freshnessSchema), undefined)

const listContentsSchema = v.pipe(
  fields({
    list_id: text,
    rows: v.array(contentsRowSchema),
    sources: v.array(contentsSourceSchema),
    observed: optionalFlag,
    freshness: optionalFreshness,
  }),
  v.transform((contents): ListContents => ({
    listID: contents.list_id,
    rows: contents.rows,
    sources: contents.sources.map((source) => ({
      id: source.id,
      type: source.type,
      custom: source.custom,
      enabled: source.enabled,
      url: source.url,
      ...(source.state === undefined ? {} : { state: source.state }),
      lastSuccessAt: source.last_success_at,
      lastFailureAt: source.last_failure_at,
      lastError: source.last_error,
    })),
    observed: contents.observed,
    freshness: contents.freshness ?? null,
  })),
)

const customListSchema = v.pipe(
  fields({
    list: fields({ id: text, title: text, domains: texts }),
    source_count: v.optional(count),
  }),
  v.transform((envelope): CustomListRecord => ({
    ...envelope.list,
    ...(envelope.source_count === undefined
      ? {}
      : { sourceCount: envelope.source_count }),
  })),
)

const sourcePreviewSchema = v.pipe(
  fields({
    id: text,
    type: sourceType,
    status: v.picklist(['ready', 'failed']),
    error_code: v.optional(text),
    domains: texts,
    domain_count: count,
    address_count: count,
    prefix_count: count,
    skipped_count: count,
  }),
  v.transform((source): ListSourcePreview => ({
    id: source.id,
    type: source.type,
    status: source.status,
    // A source that succeeded states no code, and an absent code is not an
    // empty one: nothing prints a blank reason.
    ...(source.error_code === undefined
      ? {}
      : { errorCode: source.error_code }),
    domains: source.domains,
    domainCount: source.domain_count,
    addressCount: source.address_count,
    prefixCount: source.prefix_count,
    skippedCount: source.skipped_count,
  })),
)

const listPreviewSchema = v.pipe(
  fields({
    list_id: text,
    sources: v.array(sourcePreviewSchema),
    domains: texts,
    domain_count: count,
    address_count: count,
    prefix_count: count,
    skipped_count: count,
  }),
  v.transform((preview): ListPreview => ({
    listID: preview.list_id,
    sources: preview.sources,
    domains: preview.domains,
    domainCount: preview.domain_count,
    addressCount: preview.address_count,
    prefixCount: preview.prefix_count,
    skippedCount: preview.skipped_count,
  })),
)

const listDomainSchema = v.pipe(
  fields({ value: text, include_subdomains: v.boolean() }),
  v.transform((domain): ListDomain => ({
    value: domain.value,
    includeSubdomains: domain.include_subdomains,
  })),
)

const listSourceSchema = fields({ id: text, type: sourceType })

// A service binary older than catalog details states neither its domains nor
// its sources. That is an older server, not a broken one, so the fields are
// absent rather than refused, and a stated count wins over a counted one
// because the server may know of sources this reply does not carry.
const listDetailSchema = v.pipe(
  fields({
    id: text,
    title: text,
    categories: texts,
    domains: v.optional(v.array(listDomainSchema), []),
    sources: v.optional(v.array(listSourceSchema), []),
    source_count: v.optional(count),
    custom: optionalFlag,
    freshness: optionalFreshness,
  }),
  v.transform((detail): ListDetail => ({
    id: detail.id,
    title: detail.title,
    categories: detail.categories,
    domains: detail.domains,
    sources: detail.sources,
    sourceCount: detail.source_count ?? detail.sources.length,
    ...(detail.custom ? { custom: true } : {}),
    ...(detail.freshness === undefined ? {} : { freshness: detail.freshness }),
  })),
)

// `custom` is required rather than optional: it decides which controls a
// category is offered, and a build that did not state it would have the surface
// guessing at ownership instead of refusing a reply outside the contract.
const categoryFields = fields({
  id: text,
  title: text,
  lists: texts,
  custom: v.boolean(),
})

// The wire already says `lists`; the screen's own property is renamed by the
// slice that owns internal identifiers, so the value is carried across here.
const categorySchema = v.pipe(
  categoryFields,
  v.transform((category): CategoryDetail => ({
    id: category.id,
    title: category.title,
    lists: category.lists,
    custom: category.custom,
  })),
)

const categoryEnvelopeSchema = v.pipe(
  fields({ category: categorySchema }),
  v.transform((envelope): CategoryDetail => envelope.category),
)

// The refusal keys the profiles that hold the object being deleted (ADR 0039).
const inUseSchema = (error: string) =>
  v.pipe(
    fields({
      error: v.literal(error),
      profiles: v.array(
        fields({ id: text, title: text, archived_at: optionalTimestamp }),
      ),
    }),
    v.transform((refused): ProfileReference[] =>
      refused.profiles.map((profile) => ({
        archivedAt: profile.archived_at,
        id: profile.id,
        title: profile.title,
      })),
    ),
  )

const listsSchema = v.pipe(
  fields({
    lists: texts,
    list_details: v.array(listDetailSchema),
    categories: v.array(categorySchema),
    default_priority: v.optional(texts),
  }),
  v.check((catalog) => {
    if (catalog.default_priority === undefined) return true
    if (catalog.default_priority.length !== catalog.lists.length) return false
    const available = new Set(catalog.lists)
    return (
      available.size === catalog.lists.length &&
      new Set(catalog.default_priority).size === available.size &&
      catalog.default_priority.every((listID) => available.has(listID))
    )
  }),
  v.transform((catalog): Omit<Catalog, 'targets'> => ({
    lists: catalog.lists,
    listDetails: catalog.list_details,
    categories: catalog.categories,
    ...(catalog.default_priority === undefined
      ? {}
      : { defaultPriority: catalog.default_priority }),
  })),
)

const defaultPrioritySchema = v.pipe(
  fields({ default_priority: texts }),
  v.transform((value): string[] => value.default_priority),
)

const targetSchema = v.pipe(
  fields({
    id: text,
    title: text,
    // Absent is the normal case, not a fault: an entry with no English
    // rendition reads in the catalog's own words in both locales.
    title_en: optionalText,
    consumers: optionalText,
    consumers_en: optionalText,
    kind: v.picklist(['router', 'app']),
    format_key: text,
    renderer_id: text,
    file_extension: text,
    manual_installation_hint: text,
    manual_installation_hint_en: optionalText,
    manual_installation_steps: texts,
    manual_installation_steps_en: v.optional(texts, []),
  }),
  v.transform((target): TargetOption => ({
    id: target.id,
    title: target.title,
    titleEn: target.title_en,
    ...(target.consumers ? { consumers: target.consumers } : {}),
    ...(target.consumers_en ? { consumersEn: target.consumers_en } : {}),
    kind: target.kind,
    formatKey: target.format_key,
    rendererID: target.renderer_id,
    fileExtension: target.file_extension,
    manualInstallationHint: target.manual_installation_hint,
    manualInstallationHintEn: target.manual_installation_hint_en,
    manualInstallationSteps: target.manual_installation_steps,
    manualInstallationStepsEn: target.manual_installation_steps_en,
  })),
)

const targetsSchema = v.pipe(
  fields({ targets: v.array(targetSchema) }),
  v.transform((catalog): TargetOption[] => catalog.targets),
)

const parseListContents: Decoder<ListContents> = decode(listContentsSchema)
const parseCustomListEnvelope: Decoder<CustomListRecord> =
  decode(customListSchema)
const parseListPreview: Decoder<ListPreview> = decode(listPreviewSchema)
const parseCategoryEnvelope: Decoder<CategoryDetail> = decode(
  categoryEnvelopeSchema,
)
const parseCategoryInUse: Decoder<ProfileReference[]> = decode(
  inUseSchema('category in use'),
)
const parseListInUse: Decoder<ProfileReference[]> = decode(
  inUseSchema('list in use'),
)
const parseLists: Decoder<Omit<Catalog, 'targets'>> = decode(listsSchema)
const parseDefaultPriority: Decoder<string[]> = decode(defaultPrioritySchema)
const parseTargets: Decoder<TargetOption[]> = decode(targetsSchema)
const parseAcknowledgement: Decoder<true> = decode(acknowledged)

const parseListRefresh: Decoder<ListRefresh> = decode(
  v.pipe(
    fields({
      refresh: fields({
        skipped_entries: v.optional(count, 0),
        failed_runs: v.optional(count, 0),
        added: v.optional(count, 0),
        removed: v.optional(count, 0),
      }),
    }),
    v.transform(({ refresh }) => ({
      skippedEntries: refresh.skipped_entries,
      failedRuns: refresh.failed_runs,
      added: refresh.added,
      removed: refresh.removed,
    })),
  ),
)
