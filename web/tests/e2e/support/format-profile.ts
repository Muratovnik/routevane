import { expect, type APIRequestContext } from '@playwright/test'

type Seeded = {
  listId: string
  profileId: string
  outputs: Record<string, string>
}

/** A profile with one format each, made through the API the screens call. */
export const seedFormatProfile = async (
  request: APIRequestContext,
  origin: string,
  name: string,
  targets: string[],
): Promise<Seeded> => {
  const headers = { Origin: origin, 'X-Routevane-Request': '1' }
  const list = await request.post(`${origin}/v1/lists`, {
    headers,
    data: { title: `${name} list`, domains: ['example.com'] },
  })
  expect(list.ok()).toBe(true)
  const { list: created } = (await list.json()) as { list: { id: string } }
  // An address beside the domain, so a format that takes only addresses has
  // something to publish.
  const entries = await request.post(
    `${origin}/v1/lists/${created.id}/domains`,
    {
      headers,
      data: { values: ['192.0.2.10'], verdict: 'include' },
    },
  )
  expect(entries.ok()).toBe(true)
  const profile = await request.post(`${origin}/v1/profiles`, {
    headers,
    data: {
      name,
      lists: [created.id],
      categories: [],
      exclusions: [],
      list_domains: {},
    },
  })
  expect(profile.ok()).toBe(true)
  const { profile: stored } = (await profile.json()) as {
    profile: { id: string }
  }
  // A build reads the profile's lists, which a refresh has resolved.
  const refreshed = await request.post(
    `${origin}/v1/profiles/${stored.id}/refresh`,
    { headers, data: {} },
  )
  expect(refreshed.ok()).toBe(true)
  const outputs: Record<string, string> = {}
  for (const target of targets) {
    const output = await request.post(
      `${origin}/v1/profiles/${stored.id}/outputs`,
      { headers, data: { target_id: target } },
    )
    expect(output.ok()).toBe(true)
    const body = (await output.json()) as { output: { id: string } }
    outputs[target] = body.output.id
  }
  return { listId: created.id, profileId: stored.id, outputs }
}
