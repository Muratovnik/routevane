import { afterEach, describe, expect, it, vi } from 'vitest'
import { useGroupImport } from '@/features/send-artifact/model/useGroupImport'
import type { RouterGroup } from '@/shared/api/deploy'
const group: RouterGroup = {
  name: 'personal',
  description: 'My group',
  interface: 'Tunnel0',
  gateway: '',
  auto: true,
  reject: true,
  ambiguous: false,
  excluded: false,
  entries: ['vpn.example'],
  on_router: 0,
  after_send: 0,
  uncovered_on_router: ['vpn.example'],
  uncovered_after_send: ['vpn.example'],
}
const model = (device = 'router.example') =>
  useGroupImport(
    () => 'out',
    () => group.interface,
    () => device,
  )
describe('copying a group', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('recovers a lost reply across comparisons without creating a second list', async () => {
    const attempts: string[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      attempts.push(body.request_id)
      if (attempts.length === 1) throw new TypeError('reply lost')
      return new Response(
        JSON.stringify({
          list: {
            id: 'custom-list',
            title: group.description,
            domains: group.entries,
          },
        }),
        { status: 201 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const first = model()
    const one = first.transfer(group)
    expect(await first.transfer(group)).toBe(false)
    expect(await one).toBe(false)
    const retry = model()
    expect(await retry.transfer(group)).toBe(true)
    expect(await retry.transfer(group)).toBe(false)
    expect(await model('other.example').transfer(group)).toBe(true)
    expect(attempts).toHaveLength(3)
    expect(attempts[0]).toMatch(/^[a-f0-9]{32}$/)
    expect(attempts[0]).toBe(attempts[1])
    expect(attempts[2]).not.toBe(attempts[1])
  })
  it('disallows a transfer when copying could change the route policy', () => {
    for (const change of [
      { excluded: true },
      { ambiguous: true },
      { auto: false },
      { gateway: '192.0.2.1' },
      { interface: 'Other' },
      { entries: [] },
      { entries: Array<string>(1025).fill('x.example') },
    ]) {
      expect(model().canImport({ ...group, ...change })).toBe(false)
    }
  })
})
