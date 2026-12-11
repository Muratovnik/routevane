import { vi } from 'vitest'

export const TIMESTAMP = '2026-09-03T09:00:00Z'

/**
 * What the service answers for one case. Built per case rather than kept at
 * module scope, so no case can be read as the setup for the next one.
 */
type Scenario = {
  lists?: string[]
  name?: string
  holdAdd?: Promise<void>
  holdCleanup?: Promise<void>
  holdRefresh?: Promise<void>
  catalogStatus?: number
  boundDevice: boolean
  diagnosticsStatus: number
  secondFailure?: boolean
  failedRebuild: boolean
  // What the failed attempt says: its code, and the lists it names, if any.
  failureCode: string
  failureLists: { id: string; title: string }[]
  fileStatus: number
  holdRoute: Promise<void> | undefined
  published: boolean
  routeStatus: number
  scheduleStatus: number
}

const defaultScenario = (): Scenario => ({
  boundDevice: false,
  diagnosticsStatus: 200,
  failedRebuild: false,
  failureCode: 'source_failed',
  failureLists: [],
  fileStatus: 200,
  holdRoute: undefined,
  published: true,
  routeStatus: 200,
  scheduleStatus: 503,
})

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const routePayload = (scenario: Scenario) => ({
  profile: {
    id: 'profile-1',
    name: scenario.name ?? 'Known profile',
    lists: scenario.lists ?? [],
    categories: [],
    exclusions: [],
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
  },
  outputs: [
    {
      id: 'output-1',
      target_id: 'keenetic',
      target_title: 'Keenetic',
      target_kind: 'router',
      device_id: scenario.boundDevice ? 'device-1' : '',
      created_at: TIMESTAMP,
      latest: scenario.published
        ? {
            id: 'artifact-1',
            snapshot_id: 'snapshot-1',
            size_bytes: 14,
            content_type: 'text/plain',
            content_created_at: TIMESTAMP,
          }
        : null,
      last_attempt: scenario.failedRebuild
        ? {
            status: 'failed',
            code: scenario.failureCode,
            completed_at: TIMESTAMP,
            ...(scenario.failureLists.length > 0
              ? { uncovered_lists: scenario.failureLists }
              : {}),
          }
        : null,
    },
    ...(scenario.secondFailure
      ? [
          {
            id: 'output-2',
            target_id: 'second',
            target_title: 'Other format',
            target_kind: 'app',
            created_at: TIMESTAMP,
            latest: null,
            last_attempt: {
              status: 'failed',
              code: 'rule_limit',
              projected_rules: 200,
              maximum_rules: 100,
              completed_at: TIMESTAMP,
            },
          },
        ]
      : []),
  ],
  resolved: scenario.lists ?? [],
  missing_categories: [],
  schedule: { interval: '', effective: 'off', follows_default: true },
})

export const installFetch = (overrides: Partial<Scenario> = {}) => {
  const scenario: Scenario = { ...defaultScenario(), ...overrides }
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    switch (String(input)) {
      case '/v1/outputs/output-1/device-objects':
        await scenario.holdCleanup
        return json({}, 503)
      case '/v1/profiles/profile-1/update':
        scenario.name = JSON.parse(String(init?.body)).name
        return json({ profile: routePayload(scenario).profile })
      case '/v1/profiles/profile-1/refresh':
        await scenario.holdRefresh
        return json({}, 503)
      case '/v1/profiles/profile-1/outputs':
        await scenario.holdAdd
        return json({
          output: {
            id: 'output-2',
            list_id: 'profile-1',
            target_id: 'singbox',
          },
        })
      case '/v1/profiles/profile-1/schedule':
        return json(
          scenario.scheduleStatus === 200
            ? {
                schedule: {
                  interval: 'daily',
                  effective: 'daily',
                  follows_default: false,
                },
              }
            : { error: 'controlled refusal' },
          scenario.scheduleStatus,
        )
      case '/v1/profiles/profile-1':
        await scenario.holdRoute
        return json(
          scenario.routeStatus === 200
            ? routePayload(scenario)
            : { error: 'controlled refusal' },
          scenario.routeStatus,
        )
      case '/v1/lists':
        return json(
          { lists: scenario.lists ?? [], list_details: [], categories: [] },
          scenario.catalogStatus,
        )
      case '/v1/targets':
        return json({
          targets: scenario.holdAdd
            ? [
                {
                  id: 'singbox',
                  title: 'sing-box',
                  kind: 'app',
                  format_key: 'json',
                  renderer_id: 'singbox',
                  file_extension: 'json',
                  manual_installation_hint: 'Install',
                  manual_installation_steps: ['Install'],
                },
              ]
            : [],
        })
      case '/v1/deployments/targets':
        return json({
          targets: scenario.boundDevice
            ? [
                {
                  target_id: 'keenetic',
                  title: 'Keenetic',
                  deployer_id: 'keenetic',
                  requirements: {
                    address_label: 'Device address',
                    address_example: 'http://192.0.2.1',
                    needs_credential: true,
                    needs_interface: true,
                    interface_label: 'Interface for routes',
                  },
                },
              ]
            : [],
        })
      case '/v1/export-formats':
        return json({ formats: [] })
      case '/v1/devices':
        return json({
          devices: scenario.boundDevice
            ? [
                {
                  id: 'device-1',
                  target_id: 'keenetic',
                  target_title: 'Keenetic',
                  name: 'Home router',
                  address: 'http://192.0.2.1',
                  account: 'admin',
                  interface: 'Wireguard0',
                  auto_deliver: false,
                  deployable: true,
                },
              ]
            : [],
          secret_store_available: false,
        })
      case '/v1/outputs/output-1/device':
        // The write is confirmed and the stored output changes with it, so the
        // profile read that follows reports the device as detached.
        scenario.boundDevice = false
        return json({
          output: {
            id: 'output-1',
            list_id: 'profile-1',
            target_id: 'keenetic',
            device_id: '',
          },
        })
      case '/v1/artifacts/artifact-1':
        return new Response('verified bytes', { status: scenario.fileStatus })
      case '/v1/snapshots/snapshot-1':
        return json(
          { routing_plan: { rules: [], excluded: [] } },
          scenario.diagnosticsStatus,
        )
      default:
        throw new Error(`Unexpected request ${String(input)}`)
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  return { fetchMock, scenario }
}
