export const RAW_HOST = 'raw.githubusercontent.com'
const githubPath = (url: URL): string | null => {
  const [, owner, repo, view, revision, ...rest] = url.pathname.split('/')
  if (
    !owner ||
    !repo ||
    !revision ||
    view !== 'blob' ||
    !rest.at(-1) ||
    url.port
  )
    return null
  return ['', owner, repo, revision, ...rest].join('/')
}

// A repository or a folder is not a feed. Accept the file view and the raw
// URL as two spellings of the same source, including GitHub's line anchor.
export const sourceURL = (input: string): string | null => {
  if (!URL.canParse(input)) return null
  const url = new URL(input)
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.href.length > 2048
  )
    return null
  if (url.hostname === 'github.com') {
    const path = githubPath(url)
    if (!path) return null
    url.hostname = RAW_HOST
    url.pathname = path
    url.hash = ''
  }
  if (
    url.hash ||
    url.pathname.endsWith('/') ||
    url.href.endsWith('?') ||
    url.href.length > 2048
  )
    return null
  return url.href
}
