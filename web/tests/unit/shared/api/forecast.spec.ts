/** What a forecast says about the entries two lists have in common. */
import { beforeEach, describe, expect, it } from 'vitest'

import { RoutevaneAPIError } from '@/shared/api/http'
import {
  previewComposition,
  refusedProfileListLimit,
} from '@/shared/api/profiles'

import {
  answer,
  draft,
  fetchMock,
  forecastPayload,
  stubFetch,
} from './support/fixtures'

beforeEach(stubFetch)

describe('forecast file limits', () => {
  it('distinguishes the build snapshot from the published file', async () => {
    const limit = {
      kind: 'snapshot_bytes',
      projected: 4941195,
      maximum: 4194304,
    }
    answer(
      forecastPayload({
        target_id: 'keenetic',
        fits: false,
        capacity_limit: limit,
      }),
    )
    const [result] = await previewComposition(draft)
    expect(result?.capacityLimit).toEqual(limit)
  })

  it('carries the output prefix and the exact byte that exceeds the file budget', async () => {
    const limit = { kind: 'bytes', projected: 262145, maximum: 262144 }
    answer(
      forecastPayload({
        target_id: 'keenetic-dns',
        fits: false,
        capacity_limit: limit,
      }),
    )
    const [result] = await previewComposition(draft, ['keenetic-dns'], [], {
      fqdnGroupPrefix: 'work',
      profileID: 'saved',
    })
    expect(result?.capacityLimit).toEqual(limit)
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({
      targets: ['keenetic-dns'],
      fqdn_group_prefix: 'work',
      profile_id: 'saved',
    })
  })

  it('accepts a selection refusal only with its status, code and exact excess', () => {
    const body = {
      error: 'operation failed',
      code: 'profile_priority_limit',
      projected_lists: 132,
      maximum_lists: 128,
    }
    const refusal = (payload: unknown, status = 422) =>
      refusedProfileListLimit(
        new RoutevaneAPIError('', status, '', {}, payload),
      )
    expect(refusal(body)).toEqual({ projected: 132, maximum: 128 })
    for (const bad of [
      { code: 'partial_coverage' },
      { error: '' },
      { projected_lists: 128 },
      { projected_lists: 129.5 },
      { maximum_lists: 0 },
      { maximum_lists: '128' },
    ])
      expect(refusal({ ...body, ...bad })).toBeNull()
    expect(refusal(body, 503)).toBeNull()
  })

  it('refuses unknown, malformed or contradictory limits instead of showing an invented refusal', async () => {
    const limit = { kind: 'groups', projected: 129, maximum: 128 }
    for (const invalid of [
      { capacity_limit: { ...limit, kind: 'unknown' } },
      { capacity_limit: { ...limit, projected: 128 } },
      { capacity_limit: { ...limit, maximum: 0 } },
      { capacity_limit: { ...limit, projected: 129.5 } },
      { capacity_limit: limit, fits: true },
    ]) {
      answer(
        forecastPayload({ target_id: 'keenetic-dns', fits: false, ...invalid }),
      )
      await expect(previewComposition(draft)).rejects.toBeInstanceOf(
        RoutevaneAPIError,
      )
    }
  })
})

describe('forecast overlap contract', () => {
  const entry = {
    rule_kind: 'domain_suffix',
    value: 'shared.example',
    lists: ['alpha', 'beta'],
  }
  it('keeps typed ownership and the explicit detail limit', async () => {
    answer(
      forecastPayload({
        overlaps: { items: [{ kind: 'duplicate', entry }], truncated: true },
      }),
    )
    const result = await previewComposition(draft)
    expect(result[0]?.overlaps).toEqual({
      items: [
        {
          kind: 'duplicate',
          entry: {
            ruleKind: 'domain_suffix',
            value: 'shared.example',
            lists: ['alpha', 'beta'],
          },
        },
      ],
      truncated: true,
    })
  })
  it('decodes complete list adjacency separately from capped details', async () => {
    answer(
      forecastPayload({
        overlaps: {
          items: [],
          truncated: true,
          summary: [
            { list_id: 'alpha', overlaps: ['beta'] },
            { list_id: 'beta', overlaps: ['alpha'] },
            { list_id: 'solo', overlaps: [] },
          ],
        },
      }),
    )
    const result = await previewComposition(draft)
    expect(result[0]?.overlaps?.summary).toEqual([
      { listID: 'alpha', overlaps: ['beta'] },
      { listID: 'beta', overlaps: ['alpha'] },
      { listID: 'solo', overlaps: [] },
    ])
  })
  it('refuses missing truncation, self-coverage and malformed relations', async () => {
    for (const overlaps of [
      { items: [] },
      { items: [{ kind: 'similar', entry }], truncated: false },
      {
        items: [{ kind: 'duplicate', entry: { ...entry, lists: ['alpha'] } }],
        truncated: false,
      },
      {
        items: [
          {
            kind: 'covered',
            entry: { ...entry, lists: ['alpha'] },
            covering: entry,
          },
        ],
        truncated: false,
      },
      { items: [{ kind: 'covered', entry }], truncated: false },
      {
        items: Array.from({ length: 101 }, () => ({
          kind: 'duplicate',
          entry,
        })),
        truncated: true,
      },
      {
        items: [],
        truncated: false,
        summary: [{ list_id: 'alpha', overlaps: ['alpha'] }],
      },
      {
        items: [],
        truncated: false,
        summary: [{ list_id: 'alpha', overlaps: ['beta', 'beta'] }],
      },
      {
        items: [],
        truncated: false,
        summary: [{ list_id: 'alpha', overlaps: ['zeta', 'beta'] }],
      },
      {
        items: [],
        truncated: false,
        summary: [
          { list_id: 'alpha', overlaps: ['beta'] },
          { list_id: 'beta', overlaps: [] },
        ],
      },
      {
        items: [],
        truncated: false,
        summary: [
          { list_id: 'beta', overlaps: [] },
          { list_id: 'beta', overlaps: [] },
        ],
      },
    ]) {
      answer(forecastPayload({ overlaps }))
      await expect(previewComposition(draft)).rejects.toBeInstanceOf(
        RoutevaneAPIError,
      )
    }
  })
})
