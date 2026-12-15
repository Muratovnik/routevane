/**
 * Whether a failed read says nothing answered or that the service answered with
 * an error. The words a screen shows depend on it: the first sends the operator
 * to start the service, the second to repeat a request the running service
 * refused.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { libraryCapacity, loadCatalog } from '@/shared/api/catalog'
import { failureKind, RoutevaneAPIError } from '@/shared/api/http'

afterEach(() => vi.unstubAllGlobals())

it('accepts only a precise library capacity refusal and never shows arbitrary service text', () => {
  const valid = {
    error: 'operation failed',
    code: 'library_capacity_limit',
    resource: 'memberships',
    projected: 16385,
    maximum: 16384,
  }
  const read = (patch: Record<string, unknown>, status = 422) =>
    libraryCapacity(
      new RoutevaneAPIError('', status, '', {}, { ...valid, ...patch }),
    )
  expect(read({})).toEqual({
    resource: 'memberships',
    projected: 16385,
    maximum: 16384,
  })
  for (const bad of [
    { code: 'other' },
    { resource: 'other' },
    { error: '' },
    { projected: 16384 },
    { projected: 16385.5 },
    { maximum: '16384' },
    { maximum: -1 },
  ])
    expect(read(bad)).toBeNull()
  expect(read({}, 503)).toBeNull()
})

const failedRead = async (): Promise<unknown> => {
  try {
    await loadCatalog()
  } catch (error) {
    return error
  }
  throw new Error('the read was expected to fail')
}

describe('failureKind', () => {
  it('says nothing answered when the request never reached the service', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    )
    expect(failureKind(await failedRead())).toBe('unreachable')
  })

  it('says the service answered when it replied with an error status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'internal' }), {
            headers: { 'Content-Type': 'application/json' },
            status: 500,
          }),
        ),
      ),
    )
    const error = await failedRead()
    expect(error).toBeInstanceOf(RoutevaneAPIError)
    expect(failureKind(error)).toBe('refused')
  })

  it('says the service answered when its reply is not JSON at all', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response('<html>Bad gateway</html>', { status: 502 }),
        ),
      ),
    )
    expect(failureKind(await failedRead())).toBe('refused')
  })

  // The desktop transport answers 503 with no body when its backend never
  // replied, which is the one status line that means nothing answered.
  it('reads the desktop transport silence as nothing answered', () => {
    expect(failureKind(new RoutevaneAPIError('x', 503))).toBe('unreachable')
    expect(
      failureKind(new RoutevaneAPIError('x', 503, '', {}, { error: 'down' })),
    ).toBe('refused')
  })
})
