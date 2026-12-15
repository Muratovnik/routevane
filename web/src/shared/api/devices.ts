import * as v from 'valibot'

import {
  acknowledged,
  decode,
  type Decoder,
  fields,
  getJSON,
  optionalFlag,
  optionalText,
  postJSON,
  text,
} from './http'

// A device the operator registered: an instance of a catalog target on their
// own network. The credential itself is deliberately absent from every shape
// here -- it is written to the operating system, never read back, and the
// registry only reports whether one is saved (ADR 0050).
export type DeviceCard = {
  id: string
  targetID: string
  targetTitle: string
  name: string
  address: string
  account: string
  interfaceName: string
  credentialKind?: 'token' | 'password'
  credentialStored: boolean
  autoDeliver: boolean
  deployable: boolean
  // Every live format bound to this connection, so a change to the connection
  // can say what it affects. Empty from a server that does not report it.
  usedBy: DeviceUse[]
}

export type ConnectionSnapshot = {
  device: string
  username: string
  interfaceName: string
}

export const connectionSnapshot = (
  device: Pick<DeviceCard, 'address' | 'account' | 'interfaceName'>,
): ConnectionSnapshot => ({
  device: device.address,
  username: device.account,
  interfaceName: device.interfaceName,
})

export const expectedConnection = (snapshot: ConnectionSnapshot) => ({
  device: snapshot.device,
  username: snapshot.username,
  interface: snapshot.interfaceName,
})

export type DeviceUse = {
  profileID: string
  profileName: string
  outputID: string
  targetID: string
  archived: boolean
}

// What saving a password learned by signing in with it (ADR 0059). A refused
// password is not saved and answers with an error instead; every result here
// means the password is kept. `code` names why it is kept unchecked, or what
// the router lacks.
export type CredentialCheck = {
  result: 'verified' | 'interface_missing' | 'unverified' | 'not_applicable'
  code: string
}

// Writes answer with the stored device, while catalog-derived card fields are
// only present on the registry read.
export type DeviceWrite = {
  id: string
  targetID?: string
  name?: string
  address?: string
  account?: string
  interfaceName?: string
  credentialKind?: 'token' | 'password'
  credentialStored?: boolean
  autoDeliver?: boolean
  // Present on the answer to saving a password.
  verification?: CredentialCheck
}

type DeviceRegistry = {
  devices: DeviceCard[]
  secretStoreAvailable: boolean
}

// A partial registry could make one compatible connection look like the only
// choice. No consumer gets a selection until every page has arrived.
export const loadDevices = async (): Promise<DeviceRegistry> => {
  const devices: DeviceCard[] = []
  const seen = new Set<string>()
  let secretStoreAvailable = true
  let path = '/v1/devices'
  for (;;) {
    const page = await getJSON(path, (value) => {
      const result = parseDevices(value)
      if (!result) return null
      if (result.next && result.next !== result.devices.at(-1)?.id) return null
      for (const device of result.devices) {
        // A repeated cursor also repeats its last row.
        if (seen.has(device.id)) return null
        seen.add(device.id)
      }
      return result
    })
    devices.push(...page.devices)
    secretStoreAvailable &&= page.secretStoreAvailable
    if (!page.next) return { devices, secretStoreAvailable }
    path = `/v1/device-page/${page.next}`
  }
}

export const registerDevice = (
  targetID: string,
  name: string,
  address: string,
  account: string,
  interfaceName: string,
): Promise<DeviceWrite> =>
  postJSON(
    '/v1/devices',
    { target_id: targetID, name, address, account, interface: interfaceName },
    parseDeviceWrite,
  )

// The target is identity and is not part of this call. Changing the address,
// the account or the interface revokes automatic delivery and removes the
// stored credential on the server, because consent named one exact destination
// and account; the credential itself never travels here. A refusal carries no
// field name, so a screen can only say which field it suspects.
export const updateDevice = (
  id: string,
  name: string,
  address: string,
  account: string,
  interfaceName: string,
): Promise<DeviceWrite> =>
  postJSON(
    `/v1/devices/${id}/update`,
    { name, address, account, interface: interfaceName },
    parseDeviceWrite,
  )

export const forgetDevice = (id: string): Promise<true> =>
  postJSON(`/v1/devices/${id}/forget`, {}, parseAcknowledgement)

// Saving a password is its own act on a connection and says nothing about
// automatic delivery. The credential leaves this tab once, to the server, which
// hands it to the operating system; nothing here keeps it and no reply carries
// it. Saving again replaces the stored one.
export const saveDeviceCredential = (
  id: string,
  destination: ConnectionSnapshot,
  credential: string,
  kind: 'password' | 'token' = 'password',
): Promise<DeviceWrite> =>
  postJSON(
    `/v1/devices/${id}/credential`,
    {
      expected_connection: expectedConnection(destination),
      credential,
      ...(kind === 'token' ? { credential_kind: kind } : {}),
    },
    parseDeviceWrite,
  )

// Removing it also turns delivery off when the format needs a password, and the
// reply carries the state that results.
export const removeDeviceCredential = (id: string): Promise<DeviceWrite> =>
  postJSON(`/v1/devices/${id}/credential/remove`, {}, parseDeviceWrite)

// Enabling a format that needs a password is refused with 409 until one is
// saved; disabling keeps the saved password.
export const enableAutoDelivery = (
  id: string,
  destination: ConnectionSnapshot,
): Promise<DeviceWrite> =>
  postJSON(
    `/v1/devices/${id}/auto-delivery`,
    { enabled: true, expected_connection: expectedConnection(destination) },
    parseDeviceWrite,
  )

export const disableAutoDelivery = (id: string): Promise<DeviceWrite> =>
  postJSON(
    `/v1/devices/${id}/auto-delivery`,
    { enabled: false },
    parseDeviceWrite,
  )

const deviceUseSchema = v.pipe(
  fields({
    profile_id: text,
    profile_name: text,
    output_id: text,
    target_id: text,
    archived: optionalFlag,
  }),
  v.transform((use): DeviceUse => ({
    profileID: use.profile_id,
    profileName: use.profile_name,
    outputID: use.output_id,
    targetID: use.target_id,
    archived: use.archived,
  })),
)

// A result this build does not know reads as no check at all, never as a
// verified one.
const verificationSchema = v.fallback(
  v.optional(
    fields({
      result: v.picklist([
        'verified',
        'interface_missing',
        'unverified',
        'not_applicable',
      ]),
      code: optionalText,
    }),
  ),
  undefined,
)

const deviceSchema = v.pipe(
  fields({
    id: text,
    target_id: text,
    target_title: text,
    name: text,
    address: text,
    account: optionalText,
    interface: optionalText,
    credential_kind: v.optional(v.literal('token')),
    credential_stored: optionalFlag,
    auto_deliver: optionalFlag,
    deployable: optionalFlag,
    used_by: v.optional(v.array(deviceUseSchema), []),
  }),
  v.transform((device): DeviceCard => ({
    id: device.id,
    targetID: device.target_id,
    targetTitle: device.target_title,
    name: device.name,
    address: device.address,
    account: device.account,
    interfaceName: device.interface,
    ...(device.credential_kind === 'token'
      ? { credentialKind: device.credential_kind }
      : {}),
    credentialStored: device.credential_stored,
    autoDeliver: device.auto_deliver,
    deployable: device.deployable,
    usedBy: device.used_by,
  })),
)

// Whether the operating system offers a secret store at all is the server's
// answer. A build that cannot say so is read as one that has none, so the form
// never offers to keep a credential nothing would hold.
const devicesSchema = v.pipe(
  fields({
    devices: v.array(deviceSchema),
    secret_store_available: optionalFlag,
    next: v.optional(v.pipe(v.string(), v.regex(/^[0-9a-f]{32}$/))),
  }),
  v.transform((registry) => ({
    devices: registry.devices,
    secretStoreAvailable: registry.secret_store_available,
    next: registry.next,
  })),
)

const parseDevices = decode(devicesSchema)
// Keep absent fields distinct from explicit empty values. The model can fill
// absent fields from the submitted operation without undoing intentional clears.
const parseDeviceWrite: Decoder<DeviceWrite> = decode(
  v.pipe(
    fields({
      device: fields({
        id: text,
        target_id: v.optional(optionalText),
        name: v.optional(optionalText),
        address: v.optional(optionalText),
        account: v.optional(optionalText),
        interface: v.optional(optionalText),
        credential_kind: v.optional(v.literal('token')),
        credential_stored: v.optional(optionalFlag),
        auto_deliver: v.optional(optionalFlag),
      }),
      verification: verificationSchema,
    }),
    v.transform(({ device, verification }): DeviceWrite => ({
      id: device.id,
      targetID: device.target_id,
      name: device.name,
      address: device.address,
      account: device.account,
      interfaceName: device.interface,
      ...(device.credential_kind === 'token'
        ? { credentialKind: device.credential_kind }
        : {}),
      credentialStored: device.credential_stored,
      autoDeliver: device.auto_deliver,
      ...(verification === undefined ? {} : { verification }),
    })),
  ),
)
const parseAcknowledgement: Decoder<true> = decode(acknowledged)
