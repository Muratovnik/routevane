import type { ImportPreview } from '@/shared/api/catalog'
import { normalizeDestination } from '@/shared/lib/destinationList'

import { RAW_HOST, sourceURL } from '@/shared/lib/sourceURL'

export const MAX_MANUAL = 1024
export const MAX_LINKS = 8
const CHATGPT = 'RockBlack-VPN/Ip-address/main/Global/ChatGPT(OpenAI)'
export const FEED_EXAMPLES = [
  ['OpenAI · v2fly', 'v2fly/domain-list-community/master/data/openai'],
  [
    'OpenAI · MetaCubeX',
    'MetaCubeX/meta-rules-dat/meta/geo/geosite/openai.yaml',
  ],
  ['ChatGPT · RockBlack · DNS', CHATGPT + '/ChatGPT_domain'],
  ['ChatGPT · RockBlack · BAT', CHATGPT + '/ChatGPT(OpenAI)_0.0.6.bat'],
  [
    'Google AI · itdoginfo',
    'itdoginfo/allow-domains/main/Services/google_ai.lst',
  ],
  ['Discord · itdoginfo', 'itdoginfo/allow-domains/main/Services/discord.lst'],
  [
    'Discord · Re-filter · IP',
    '1andrevich/Re-filter-lists/main/discord_ips.lst',
  ],
].map(([label = '', path = '']) => ({
  label,
  value: 'https://' + RAW_HOST + '/' + path,
}))

// Only offer files in the local collection. A pasted repository never
// silently enables a service, pulls in siblings or follows an include.
export const folderExamples = (value: string) => {
  if (!URL.canParse(value)) return []
  const url = new URL(value)
  if (
    url.origin !== 'https://github.com' ||
    url.search ||
    url.username ||
    url.password
  )
    return []
  const parts = url.pathname.split('/').filter(Boolean)
  const [owner, repo, kind, ref, ...folders] = parts
  if (!owner || !repo || (kind && (kind !== 'tree' || !ref))) return []
  const prefix =
    [owner, repo, ...(ref ? [ref, ...folders] : [])].join('/').toLowerCase() +
    '/'
  return FEED_EXAMPLES.filter((example) =>
    new URL(example.value).pathname.slice(1).toLowerCase().startsWith(prefix),
  )
}

export const importLinks = (text: string) => {
  const items = new Set<string>()
  let invalid = 0
  const lines = text.split(/\r?\n/)
  for (const [index, raw] of lines.entries()) {
    const value = raw.trim()
    if (!value) continue
    const url = sourceURL(value)
    if (!url) {
      invalid ||= index + 1
      continue
    }
    items.add(url)
  }
  return { urls: [...items], invalid }
}

export const manualEntries = (text: string) => {
  const entries = new Set<string>()
  let duplicates = 0
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const value = line.trim()
    if (!value || value.startsWith('#')) continue
    const canonical = normalizeDestination(value)
    if (!canonical) return { values: [], invalid: index + 1, duplicates }
    if (entries.has(canonical)) duplicates += 1
    entries.add(canonical)
  }
  return { values: [...entries].sort(), invalid: 0, duplicates }
}

export const mergePreview = (
  manual: ReturnType<typeof manualEntries>,
  feeds: ImportPreview[],
) => {
  const values = new Set(manual.values)
  let duplicates = manual.duplicates
  for (const item of feeds) {
    duplicates += item.duplicates
    for (const value of item.values) {
      if (values.has(value)) duplicates += 1
      values.add(value)
    }
  }
  return { values: [...values].sort(), duplicates }
}
