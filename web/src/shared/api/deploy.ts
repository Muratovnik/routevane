import * as v from 'valibot'

import {
  count,
  decode,
  type Decoder,
  fields,
  getJSON,
  mutationHeaders,
  optionalText,
  postJSON,
  requestDescribed,
  RoutevaneAPIError,
  text,
} from './http'

// A deployable target says what its deployer needs. The form is built from this
// rather than from a list of devices the screen keeps, so a destination that
// takes no credential never asks for one.
export type ConnectionRequirements = {
  addressLabel: string
  addressExample: string
  supportsToken?: boolean
  needsCredential: boolean
  needsInterface: boolean
  interfaceLabel: string
}

export type DeployableTarget = {
  targetID: string
  title: string
  deployerID: string
  requirements: ConnectionRequirements
}

export type DeployConnection =
  | {
      device: string
      username: string
      token?: string
      password: string
      interfaceName: string
    }
  | {
      deviceID: string
      token?: string
      password: string
      expectedConnection: {
        device: string
        username: string
        interfaceName: string
      }
    }

const comparisonSchema = fields({
  groups: v.array(
    fields({
      name: text,
      description: v.string(),
      interface: v.string(),
      gateway: v.string(),
      auto: v.boolean(),
      reject: v.boolean(),
      ambiguous: v.boolean(),
      excluded: v.boolean(),
      entries: v.array(text),
      on_router: count,
      after_send: count,
      uncovered_on_router: v.array(text),
      uncovered_after_send: v.array(text),
    }),
  ),
  routes: v.array(
    fields({
      prefix: text,
      description: v.string(),
      interface: v.string(),
      covered: v.boolean(),
      removal_command: v.optional(text),
    }),
  ),
})
export type RouterComparison = v.InferOutput<typeof comparisonSchema>
export type RouterGroup = RouterComparison['groups'][number]
export type DeployPlan = {
  comparison?: RouterComparison
  routeChanges?: { upsert: string[]; remove: string[] }
  artifactID: string
  artifactHash: string
  targetID: string
  title: string
  deployerID: string
  sizeBytes: number
  fqdnChanges?: string[]
}

export type DeployEvent = {
  step: string
  outcome: string
  detail: string
}

export type DeployOutcome = {
  status: DeploymentAttemptStatus
  attemptID: string
  artifactID: string
  applied: boolean
  rolledBack: boolean
  deployerID: string
  vendor: string
  firmwareVersion: string
  interfaceName: string
  backupHash: string
  events: DeployEvent[]
  error: string
}

export type DeploymentAttemptStatus = 'succeeded' | 'failed' | 'outcome_unknown'

export const loadDeployableTargets = (): Promise<DeployableTarget[]> =>
  getJSON('/v1/deployments/targets', parseDeployableTargets)

// planDeployment asks what a deployment would do. DNS plans read the device
// to preview exact owned changes without modifying its configuration.
// The credential is sent because the deployer validates it, and it is never
// stored by this module.
export const planDeployment = (
  artifactID: string,
  connection: DeployConnection,
  compare = false,
): Promise<DeployPlan> =>
  postJSON(
    `/v1/artifacts/${artifactID}/deploy`,
    { ...deployBody(connection, false), ...(compare ? { compare: true } : {}) },
    parseDeployPlan,
  )

// applyDeployment keeps the audit trail on failure. A refused or rolled-back
// deployment answers with a non-2xx status and a body that still describes every
// step, and that record is the most useful thing an operator can be shown.
export const applyDeployment = async (
  artifactID: string,
  connection: DeployConnection,
  attemptID: string,
): Promise<DeployOutcome> =>
  requestDescribed(
    `/v1/artifacts/${artifactID}/deploy`,
    {
      method: 'POST',
      headers: mutationHeaders,
      body: JSON.stringify({
        ...deployBody(connection, true),
        attempt_id: attemptID,
      }),
    },
    parseDeployOutcome,
    'Применение не выполнено.',
  )

export const loadDeploymentAttempt = (
  attemptID: string,
): Promise<DeployOutcome> =>
  getJSON(`/v1/deployment-attempts/${attemptID}`, parseDeployOutcome)

export const createDeploymentAttemptID = (): string =>
  globalThis.crypto.randomUUID().replaceAll('-', '')

// Only an explicit server guarantee permits a fresh write after a refusal.
// A missing attempt or a failed transport can still hide an accepted write.
export const deploymentNotStarted = (error: unknown): boolean =>
  error instanceof RoutevaneAPIError &&
  error.status >= 400 &&
  parseNotStarted(error.payload) !== null

const parseNotStarted = decode(fields({ attempt_started: v.literal(false) }))

const deployBody = (
  connection: DeployConnection,
  confirm: boolean,
): Record<string, unknown> =>
  'deviceID' in connection
    ? {
        device_id: connection.deviceID,
        expected_connection: {
          device: connection.expectedConnection.device,
          username: connection.expectedConnection.username,
          interface: connection.expectedConnection.interfaceName,
        },
        ...(connection.token
          ? { token: connection.token }
          : { password: connection.password }),
        confirm,
      }
    : {
        device: connection.device,
        username: connection.username,
        ...(connection.token
          ? { token: connection.token }
          : { password: connection.password }),
        interface: connection.interfaceName,
        confirm,
      }

const requirementsSchema = v.pipe(
  fields({
    address_label: text,
    address_example: text,
    supports_token: v.optional(v.boolean()),
    needs_credential: v.boolean(),
    needs_interface: v.boolean(),
    interface_label: optionalText,
  }),
  // The interface label is only meaningful when an interface is required, and
  // a form that must ask for one cannot ask for it unlabelled.
  v.check(
    (requirements) =>
      !requirements.needs_interface || requirements.interface_label !== '',
  ),
  v.transform((requirements): ConnectionRequirements => ({
    addressLabel: requirements.address_label,
    addressExample: requirements.address_example,
    ...(requirements.supports_token ? { supportsToken: true } : {}),
    needsCredential: requirements.needs_credential,
    needsInterface: requirements.needs_interface,
    interfaceLabel: requirements.interface_label,
  })),
)

const deployableTargetSchema = v.pipe(
  fields({
    target_id: text,
    title: text,
    deployer_id: text,
    requirements: requirementsSchema,
  }),
  v.transform((target): DeployableTarget => ({
    targetID: target.target_id,
    title: target.title,
    deployerID: target.deployer_id,
    requirements: target.requirements,
  })),
)

const deployableTargetsSchema = v.pipe(
  fields({ targets: v.array(deployableTargetSchema) }),
  v.transform((payload): DeployableTarget[] => payload.targets),
)

const deployPlanSchema = v.pipe(
  fields({
    plan: fields({
      artifact_id: text,
      artifact_hash: text,
      target_id: text,
      title: text,
      deployer_id: text,
      size_bytes: count,
      fqdn_changes: v.optional(v.array(text)),
      comparison: v.optional(comparisonSchema),
      route_changes: v.optional(
        fields({ upsert: v.array(text), remove: v.array(text) }),
      ),
    }),
  }),
  v.transform((envelope): DeployPlan => ({
    artifactID: envelope.plan.artifact_id,
    artifactHash: envelope.plan.artifact_hash,
    targetID: envelope.plan.target_id,
    title: envelope.plan.title,
    deployerID: envelope.plan.deployer_id,
    sizeBytes: envelope.plan.size_bytes,
    ...(envelope.plan.comparison && { comparison: envelope.plan.comparison }),
    ...(envelope.plan.route_changes && {
      routeChanges: envelope.plan.route_changes,
    }),
    ...(envelope.plan.fqdn_changes === undefined
      ? {}
      : { fqdnChanges: envelope.plan.fqdn_changes }),
  })),
)

const deployEventSchema = fields({
  step: text,
  outcome: text,
  detail: optionalText,
})

// A reply that states no steps at all is not malformed: a deployment refused
// before it started took none. A step that does not say what it was is
// malformed, and it refuses the whole outcome.
const deployEventsSchema = v.optional(
  v.union([
    v.array(deployEventSchema),
    v.pipe(
      v.custom<unknown>((value) => !Array.isArray(value)),
      v.transform((): DeployEvent[] => []),
    ),
  ]),
  [],
)

const deployOutcomeSchema = v.pipe(
  fields({
    attempt_id: text,
    artifact_id: text,
    status: v.picklist(['succeeded', 'failed', 'outcome_unknown']),
    result: fields({
      applied: v.boolean(),
      rolled_back: v.boolean(),
      // The device identifies itself as far as it can. Which of its facts the
      // deployer learned depends on the device, so each is optional while the
      // block itself is not.
      device: fields({
        deployer_id: optionalText,
        vendor: optionalText,
        firmware_version: optionalText,
        interface: optionalText,
      }),
      backup: v.fallback(
        v.pipe(
          fields({ hash: text }),
          v.transform((backup): string => backup.hash),
        ),
        '',
      ),
      events: deployEventsSchema,
    }),
    error: optionalText,
  }),
  v.transform((payload): DeployOutcome => ({
    status: payload.status,
    attemptID: payload.attempt_id,
    artifactID: payload.artifact_id,
    applied: payload.result.applied,
    rolledBack: payload.result.rolled_back,
    deployerID: payload.result.device.deployer_id,
    vendor: payload.result.device.vendor,
    firmwareVersion: payload.result.device.firmware_version,
    interfaceName: payload.result.device.interface,
    backupHash: payload.result.backup,
    events: payload.result.events,
    error: payload.error,
  })),
)

const parseDeployableTargets: Decoder<DeployableTarget[]> = decode(
  deployableTargetsSchema,
)
const parseDeployPlan: Decoder<DeployPlan> = decode(deployPlanSchema)
const parseDeployOutcome: Decoder<DeployOutcome> = decode(deployOutcomeSchema)
