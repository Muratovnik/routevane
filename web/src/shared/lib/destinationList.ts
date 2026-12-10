/**
 * One reader for every way an operator hands Routevane a set of destinations:
 * a typed list, a JSON array, or a router's own routes file. A destination is
 * a domain, an IPv4 or IPv6 address, or a network in CIDR form — the three
 * shapes the list card shows and the list API accepts.
 *
 * The grammar is deliberately the server's rather than a looser one. The batch
 * endpoint refuses a whole submission over a single malformed value, so a token
 * this reader is unsure about is dropped and counted instead of sent.
 */

export type DestinationList = {
  values: string[]
  skipped: number
}

// A batch file is mostly not destinations: its labels and remarks are expected
// content, so they are dropped in silence. `skipped` counts only what looked
// like a destination and was not one.
const commentPrefixes = ['#', '//', ';']
const REMARK = /^rem(\s|$)/i
const ROUTE_COMMAND = /^route(\s|$)/i
const ROUTE_ADD = /^route\s+add\s+(\S+)\s+mask\s+(\S+)(\s|$)/i
// Go's address parser refuses a leading zero in an OCTET or in a prefix length,
// so this one does too rather than send a value the server will reject.
const OCTET = /^(0|[1-9]\d{0,2})$/
const PREFIX_BITS = /^(0|[1-9]\d*)$/

export const parseDestinationList = (
  text: string,
  options?: { preserveDuplicates: boolean },
): DestinationList => {
  const body = stripBOM(text)
  const collector = createCollector(options?.preserveDuplicates ?? false)
  const items = jsonArray(body.trim())
  if (
    items === null &&
    (body.trim().startsWith('[') || body.trim().startsWith('{'))
  )
    return { values: [], skipped: 1 }
  if (items !== null) {
    for (const item of items) {
      if (typeof item === 'string') collector.take(item)
      else collector.skip()
    }
    return collector.result()
  }
  for (const rawLine of body.split(/\r?\n/)) {
    const line = stripBOM(rawLine).trim()
    if (line === '' || isComment(line)) continue
    if (ROUTE_COMMAND.test(line)) {
      // A route command Routevane cannot read is never reduced to its first
      // word: `route` would pass as a domain and take the whole batch down.
      const destination = routeDestination(line)
      if (destination === null) collector.skip()
      else collector.take(destination)
      continue
    }
    collector.take(line.split(/\s(?:#|;|\/\/)/, 1)[0] ?? '')
  }
  return collector.result()
}

export const normalizeDomain = (value: string): string | null => {
  const domain = value.trim().replace(/\.$/, '').toLowerCase()
  if (domain === '' || domain.length > 253 || /[^a-z0-9.-]/.test(domain))
    return null
  const labels = domain.split('.')
  const valid = labels.every(
    (label) =>
      label !== '' &&
      label.length <= 63 &&
      !label.startsWith('-') &&
      !label.endsWith('-'),
  )
  // An all-digit last label is a mistyped address, not a domain. Without this
  // `10.0.0.256` would be filed as a name and quietly routed as one.
  if (!valid || /^\d+$/.test(labels.at(-1) ?? '')) return null
  return domain
}

const createCollector = (preserveDuplicates: boolean) => {
  const values: string[] = []
  const seen = new Set<string>()
  let skipped = 0
  return {
    result: (): DestinationList => ({ skipped, values }),
    skip: (): void => {
      skipped += 1
    },
    take: (token: string): void => {
      const value = normalizeDestination(token)
      if (value === null) {
        skipped += 1
        return
      }
      // The same destination named twice is one destination, not a refusal.
      const key = value.toLowerCase()
      if (!preserveDuplicates && seen.has(key)) return
      seen.add(key)
      values.push(value)
    },
  }
}

export const normalizeDestination = (token: string): string | null => {
  const value = token.trim()
  if (value === '') return null
  if (value.includes('/')) return normalizePrefix(value)
  if (isIPv4(value)) return value
  if (value.includes(':')) return canonicalIPv6(value)
  return normalizeDomain(value)
}

const normalizePrefix = (value: string): string | null => {
  const slash = value.indexOf('/')
  const address = value.slice(0, slash)
  const bits = value.slice(slash + 1)
  if (!PREFIX_BITS.test(bits)) return null
  const length = Number(bits)
  if (isIPv4(address)) return maskIPv4(address, length)
  return canonicalIPv6(address, length)
}

const isIPv4 = (value: string): boolean => {
  const octets = value.split('.')
  return (
    octets.length === 4 &&
    octets.every((part) => OCTET.test(part) && Number(part) <= 255)
  )
}

// Mask host bits before counting unique entries, matching netip.Prefix.Masked.
const masked = (numbers: number[], bits: number, width: number) =>
  numbers.map((part, index) => {
    const host = Math.max(0, Math.min(width, (index + 1) * width - bits))
    return Math.floor(part / 2 ** host) * 2 ** host
  })
const maskIPv4 = (address: string, length: number): string | null => {
  if (length < 0 || length > 32) return null
  return (
    masked(address.split('.').map(Number), length, 8).join('.') + '/' + length
  )
}

// URL provides the browser's standard IPv6 parser and shortest spelling.
// No request is sent. Exclude zone IDs, paths and credentials before parsing.
const canonicalIPv6 = (address: string, length?: number): string | null => {
  if (
    !address.includes(':') ||
    !/^[0-9a-f:.]+$/i.test(address) ||
    (length !== undefined && length > 128)
  )
    return null
  const authority = 'https://[' + address + ']/'
  if (!URL.canParse(authority)) return null
  const value = new URL(authority).hostname.slice(1, -1)
  const [start = '', end = ''] = value.split('::')
  const left = start ? start.split(':') : []
  const right = end ? end.split(':') : []
  const groups = [
    ...left,
    ...Array<string>(8 - left.length - right.length).fill('0'),
    ...right,
  ].map((part) => Number.parseInt(part, 16))
  if (groups.slice(0, 5).every((n) => n === 0) && groups[5] === 65535) {
    const ip = groups
      .slice(6)
      .flatMap((part) => [Math.floor(part / 256), part % 256])
      .join('.')
    return length === undefined ? ip : maskIPv4(ip, length - 96)
  }
  if (length === undefined) return value
  const network = masked(groups, length, 16)
    .map((n) => n.toString(16))
    .join(':')
  return (
    new URL('https://[' + network + ']/').hostname.slice(1, -1) + '/' + length
  )
}

// `route ADD 34.0.240.0 MASK 255.255.240.0 0.0.0.0` is how a Keenetic states a
// network, and a host mask states a single address.
const routeDestination = (line: string): string | null => {
  const match = ROUTE_ADD.exec(line)
  if (match === null) return null
  const [, address = '', mask = ''] = match
  if (!isIPv4(address) || !isIPv4(mask)) return null
  const length = prefixLength(mask)
  if (length === null) return null
  return length === 32 ? address : `${address}/${length}`
}

const prefixLength = (mask: string): number | null => {
  const bits = mask
    .split('.')
    .reduce((total, part) => total * 256 + Number(part), 0)
  // A prefix mask is a run of ones followed by a run of zeros. Anything else is
  // a filter, not a network, and Routevane does not invent a network from it.
  for (let length = 0; length <= 32; length += 1) {
    if (bits === 2 ** 32 - 2 ** (32 - length)) return length
  }
  return null
}

const jsonArray = (text: string): unknown[] | null => {
  if (!text.startsWith('[')) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

const isComment = (line: string): boolean =>
  /^::(?:\s|$)/.test(line) ||
  commentPrefixes.some((prefix) => line.startsWith(prefix)) ||
  REMARK.test(line)

// A file saved by a Windows tool opens with a byte order mark, which would
// otherwise make its first destination unreadable.
const stripBOM = (value: string): string =>
  value.codePointAt(0) === 0xfeff ? value.slice(1) : value
