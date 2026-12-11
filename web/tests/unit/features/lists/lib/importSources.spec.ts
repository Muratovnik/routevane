import { describe, expect, it } from 'vitest'
import {
  importLinks,
  manualEntries,
  mergePreview,
  folderExamples,
} from '@/features/lists/lib/importSources'
import { useImportSources } from '@/features/lists/model/useImportSources'
import { nextTick } from 'vue'
import { sourceURL } from '@/shared/lib/sourceURL'

describe('source assembly', () => {
  it('keeps a malformed draft intact and allows a file retry after correction', async () => {
    const sources = useImportSources()
    sources.entries.value = 'local.example\ninvalid row'
    const file = new File(['from-file.example'], 'sample.txt')
    await sources.readFile(file)
    expect(sources.entries.value).toBe('local.example\ninvalid row')
    expect(sources.fileNote.value).toContain('2')
    expect(sources.fileName.value).toBe('')
    sources.entries.value = 'local.example'
    expect(sources.fileNote.value).toBe('')
    await sources.readFile(file)
    expect(sources.manual.value.values).toEqual([
      'from-file.example',
      'local.example',
    ])
    expect(sources.fileName.value).toBe('sample.txt')
    expect(sources.fileNote.value).not.toBe('')
  })

  it('forgets the snapshot switch when the last linked source is removed', async () => {
    const sources = useImportSources()
    const url = 'https://example.org/list.txt'
    sources.add(url)
    await nextTick()
    sources.snapshot.value = true
    sources.remove(url)
    await nextTick()
    expect(sources.snapshot.value).toBe(false)
  })

  it('joins a file link with its raw equivalent, never a repository, credentials or a folder', () => {
    const raw =
      'https://raw.githubusercontent.com/itdoginfo/allow-domains/main/Services/google_ai.lst'
    expect(
      importLinks(
        'https://github.com/itdoginfo/allow-domains/blob/main/Services/google_ai.lst#L1\n' +
          raw,
      ),
    ).toEqual({ urls: [raw], invalid: 0 })
    for (const url of [
      'https://github.com/a/b',
      'https://github.com/a/b/tree/main/data',
      'https://key@host.example/file',
      'http://example.com/ip',
      'https://example.com/file?key=x',
    ])
      expect(sourceURL(url)).toBeNull()
  })
  it('suggests specific files without automatically subscribing to a folder', () => {
    expect(
      folderExamples(
        'https://github.com/v2fly/domain-list-community/tree/master/data',
      ).map((x) => x.label),
    ).toEqual(['OpenAI · v2fly'])
    expect(
      folderExamples('https://github.com/itdoginfo/allow-domains/'),
    ).toHaveLength(2)
    expect(
      folderExamples(
        'https://github.com/itdoginfo/allow-domains/tree/main/Other',
      ),
    ).toEqual([])
    expect(
      folderExamples('https://github.com.evil.test/itdoginfo/allow-domains'),
    ).toEqual([])
    expect(importLinks('https://example.org/all\nno-url')).toEqual({
      urls: ['https://example.org/all'],
      invalid: 2,
    })
  })
  it('reports duplicates between links and typed entries and locates a bad line', () => {
    const manual = manualEntries(
      'A.example\na.example.\n203.0.113.4\n203.0.114.0/24',
    )
    expect(
      mergePreview(manual, [
        {
          values: ['a.example', 'b.example'],
          skipped: 1,
          duplicates: 2,
          refused: {},
        },
      ]),
    ).toEqual({
      duplicates: 4,
      values: ['203.0.113.4', '203.0.114.0/24', 'a.example', 'b.example'],
    })
    expect(manualEntries('a.example\n\n10.0.0.999').invalid).toBe(3)
  })
})
