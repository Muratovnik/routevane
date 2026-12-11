import { computed, ref, shallowRef, watch } from 'vue'
import { inspectListSource, type ImportPreview } from '@/shared/api/catalog'
import { sourceURL } from '@/shared/lib/sourceURL'
import { useLocale } from '@/shared/i18n/useLocale'
import { parseDestinationList } from '@/shared/lib/destinationList'
import {
  importLinks,
  manualEntries,
  MAX_LINKS,
  MAX_MANUAL,
  mergePreview,
  folderExamples,
} from '../lib/importSources'

const MAX_FILE_BYTES = 1024 * 1024

export const useImportSources = () => {
  const { t } = useLocale()
  const links = ref('')
  const entries = ref('')
  const snapshot = ref(false)
  const reading = ref(false)
  const fileName = ref('')
  const fileNote = ref('')
  const linksError = ref('')
  const results = shallowRef(new Map<string, ImportPreview | null>())
  const parsed = computed(() => importLinks(links.value))
  const suggestions = computed(() => {
    const line = parsed.value.invalid
    if (!line) return null
    const value = links.value.split(/\r?\n/)[line - 1]?.trim() ?? ''
    const choices = folderExamples(value)
    return choices.length ? { line, choices } : null
  })
  const chooseFile = (url: string) => {
    if (!suggestions.value?.choices.some((item) => item.value === url)) return
    const lines = links.value.split(/\r?\n/)
    lines[suggestions.value.line - 1] = url
    links.value = lines.join('\n')
  }
  const manual = computed(() => manualEntries(entries.value))
  const rows = computed(() =>
    parsed.value.urls.map((url) => ({ url, preview: results.value.get(url) })),
  )
  const checked = computed(
    () =>
      !parsed.value.invalid &&
      rows.value.every(
        (row) =>
          row.preview !== undefined &&
          row.preview !== null &&
          row.preview.values.length > 0,
      ),
  )
  const total = computed(() =>
    mergePreview(
      manual.value,
      rows.value.flatMap((row) => (row.preview ? [row.preview] : [])),
    ),
  )
  let generation = 0
  const reset = () => {
    generation += 1
    reading.value = false
    links.value = ''
    entries.value = ''
    fileName.value = ''
    fileNote.value = ''
    snapshot.value = false
    linksError.value = ''
    results.value = new Map()
  }
  watch(
    entries,
    () => {
      if (!reading.value) fileNote.value = ''
    },
    { flush: 'sync' },
  )
  watch(links, () => {
    linksError.value = ''
    const current = new Set(parsed.value.urls)
    if (links.value.trim() === '') snapshot.value = false
    results.value = new Map(
      [...results.value].filter(([url]) => current.has(url)),
    )
  })
  const remove = (url: string) => {
    links.value = links.value
      .split(/\r?\n/)
      .filter((raw) => sourceURL(raw.trim()) !== url)
      .join('\n')
  }
  const add = (url: string) => {
    if (!url || parsed.value.urls.includes(url)) return
    links.value = [links.value.trim(), url].filter(Boolean).join('\n')
  }
  const validate = () => {
    if (parsed.value.invalid)
      linksError.value = t('import.badLink', { line: parsed.value.invalid })
    else if (rows.value.length > MAX_LINKS) linksError.value = t('import.limit')
    else linksError.value = ''
    return !linksError.value
  }
  const inspect = async () => {
    if (reading.value || !validate()) return
    const current = ++generation
    reading.value = true
    const batch = rows.value.filter((row) => !row.preview?.values.length)
    const pending = batch.length > 0 ? batch : rows.value
    await Promise.all(
      pending.map(async ({ url }) => {
        const data = await inspectListSource(url).catch(() => null)
        if (current === generation)
          results.value = new Map(results.value).set(url, data)
      }),
    )
    if (current === generation) reading.value = false
  }
  const readFile = async (file: File) => {
    if (reading.value) return
    fileNote.value = ''
    // Appending after an invalid line would hide the new values from the
    // preview and bypass the combined entry limit.
    if (manual.value.invalid) {
      fileNote.value = t('listCard.new.domains.invalid', {
        line: manual.value.invalid,
      })
      return
    }
    if (file.size > MAX_FILE_BYTES) {
      fileNote.value = t('import.largeFile')
      return
    }
    const current = ++generation
    reading.value = true
    try {
      const body = new TextDecoder('utf-8', { fatal: true }).decode(
        await file.arrayBuffer(),
      )
      if (current !== generation) return
      const result = parseDestinationList(body, { preserveDuplicates: true })
      if (result.values.length === 0) {
        fileNote.value = t('import.badFile')
        return
      }
      const next = [entries.value.trim(), ...result.values]
        .filter(Boolean)
        .join('\n')
      if (manualEntries(next).values.length > MAX_MANUAL) {
        fileNote.value = t('listCard.new.domains.limit')
        return
      }
      entries.value = next
      fileName.value = file.name
      fileNote.value = t('import.fileResult', {
        count: result.values.length,
        skipped: result.skipped,
      })
    } catch {
      if (current === generation) fileNote.value = t('import.badFile')
    } finally {
      if (current === generation) reading.value = false
    }
  }
  const prepare = () => {
    if (!validate()) return false
    if (!checked.value) {
      linksError.value = t('import.checkFirst')
      return false
    }
    return true
  }
  return {
    links,
    entries,
    snapshot,
    reading,
    fileName,
    fileNote,
    suggestions,
    chooseFile,
    linksError,
    rows,
    manual,
    checked,
    total,
    reset,
    remove,
    add,
    inspect,
    readFile,
    prepare,
  }
}
