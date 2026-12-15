import * as v from 'valibot'

import { invalidateCatalogCache } from './catalog'
import {
  decode,
  type Decoder,
  mutationHeaders,
  requestJSON,
  requestFile,
  RoutevaneAPIError,
  text,
} from './http'

export type ConfigTransferCounts = {
  customCategories: number
  customLists: number
  customSources: number
  devices: number
  outputs: number
  routes: number
}

export type ConfigTransferWarning =
  | 'custom_sources_require_recreation'
  | 'devices_require_credentials'
  | 'automatic_delivery_disabled'
  | 'outputs_require_publication'

export type ConfigTransferPreview = {
  canApply: true
  counts: ConfigTransferCounts
  digest: string
  warnings: ConfigTransferWarning[]
}

export type ConfigTransferApplyResult = {
  applied: true
  counts: ConfigTransferCounts
}

export type ConfigTransferExport = { blob: Blob; fileName: string }

export type ConfigTransferLimit = 'profiles' | 'devices' | 'outputs' | 'other'

const readTransferLimit = decode(
  v.pipe(
    v.object({
      error: text,
      code: v.literal('config_transfer_limit_exceeded'),
      path: v.optional(text),
    }),
    v.transform(({ path }): ConfigTransferLimit =>
      path === 'profiles' || path === 'devices' || path === 'outputs'
        ? path
        : 'other',
    ),
  ),
)

export const configTransferLimit = (
  reason: unknown,
): ConfigTransferLimit | null =>
  reason instanceof RoutevaneAPIError && reason.status === 422
    ? readTransferLimit(reason.payload)
    : null

const FALLBACK_FILE_NAME = 'routevane-config.json'
const CONFIG_TRANSFER_DIGEST_HEADER = 'X-Routevane-Transfer-Digest'

export const configTransferMaximumFileBytes = 96 * 1024 * 1024

/**
 * A portable configuration is opaque to the client. The server is the one
 * authority on its version and fields. The browser keeps the exact decoded
 * UTF-8 text so duplicate keys, whitespace, and ordering reach preview and
 * apply unchanged.
 */
declare const configTransferDocument: unique symbol
export type ConfigTransferDocument = string & {
  readonly [configTransferDocument]: true
}

export const requestConfigTransferExport = (): Promise<ConfigTransferExport> =>
  requestFile(
    '/v1/config-transfer/export',
    { method: 'GET' },
    async (response) => ({
      blob: await response.blob(),
      fileName: fileNameFromDisposition(
        response.headers.get('Content-Disposition') ?? '',
      ),
    }),
  )

export const downloadConfigTransfer = async (): Promise<void> => {
  const file = await requestConfigTransferExport()
  const url = URL.createObjectURL(file.blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = file.fileName
    anchor.hidden = true
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  } finally {
    URL.revokeObjectURL(url)
  }
}

export const previewConfigTransfer = (
  document: ConfigTransferDocument,
): Promise<ConfigTransferPreview> =>
  requestJSON(
    '/v1/config-transfer/preview',
    { method: 'POST', headers: mutationHeaders, body: document },
    parsePreview,
  )

// An apply writes custom lists and categories, which the session's cached
// catalog describes, so it discards that copy whatever the answer: a request
// whose answer never arrived may still have committed on the server.
export const applyConfigTransfer = async (
  previewDigest: string,
  transfer: ConfigTransferDocument,
): Promise<ConfigTransferApplyResult> => {
  try {
    return await requestJSON(
      '/v1/config-transfer/apply',
      {
        method: 'POST',
        headers: {
          ...mutationHeaders,
          [CONFIG_TRANSFER_DIGEST_HEADER]: previewDigest,
        },
        body: transfer,
      },
      parseApplyResult,
    )
  } finally {
    invalidateCatalogCache()
  }
}

// Content-Disposition is an HTTP header, not a trusted path. The exported
// document is JSON, so any name outside this compact portable-file grammar is
// replaced instead of giving the browser a path, control character or another
// file type to interpret.
const fileNameFromDisposition = (disposition: string): string => {
  // Prefer RFC 5987's UTF-8 form, then the ordinary filename parameter. The
  // value is still reduced to a basename-like, JSON-only name before it is
  // handed to `download`; a header must never supply a path or control byte.
  const encoded = /(?:^|;)\s*filename\*=(?:UTF-8'')?([^;\r\n]+)/i.exec(
    disposition,
  )?.[1]
  const quoted = /(?:^|;)\s*filename="([^"\r\n]+)"/i.exec(disposition)?.[1]
  const bare = /(?:^|;)\s*filename=([^;\s]+)/i.exec(disposition)?.[1]
  const candidate = (encoded ?? quoted ?? bare ?? '').trim()
  let fileName = candidate
  if (encoded !== undefined) {
    try {
      fileName = decodeURIComponent(candidate)
    } catch {
      return FALLBACK_FILE_NAME
    }
  }
  if (
    fileName === '' ||
    fileName.length > 128 ||
    !/\.json$/i.test(fileName) ||
    /[\\/]/.test(fileName) ||
    [...fileName].some((character) => {
      const code = character.charCodeAt(0)
      return code < 0x20 || code === 0x7f
    }) ||
    fileName === '.' ||
    fileName === '..' ||
    fileName.includes('..')
  ) {
    return FALLBACK_FILE_NAME
  }
  return fileName
}

const digest = v.pipe(text, v.regex(/^sha256:[a-f0-9]{64}$/))

const countsSchema = v.pipe(
  v.strictObject({
    custom_lists: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(0),
      v.safeInteger(),
    ),
    custom_categories: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(0),
      v.safeInteger(),
    ),
    custom_sources: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(0),
      v.safeInteger(),
    ),
    profiles: v.pipe(v.number(), v.integer(), v.minValue(0), v.safeInteger()),
    devices: v.pipe(v.number(), v.integer(), v.minValue(0), v.safeInteger()),
    outputs: v.pipe(v.number(), v.integer(), v.minValue(0), v.safeInteger()),
  }),
  v.transform((counts): ConfigTransferCounts => ({
    customLists: counts.custom_lists,
    customCategories: counts.custom_categories,
    customSources: counts.custom_sources,
    routes: counts.profiles,
    devices: counts.devices,
    outputs: counts.outputs,
  })),
)

const warningSchema = v.pipe(
  v.strictObject({
    code: v.picklist([
      'devices_require_credentials',
      'automatic_delivery_disabled',
      'outputs_require_publication',
      'custom_sources_require_recreation',
    ]),
  }),
  v.transform((warning): ConfigTransferWarning => warning.code),
)

const warningsSchema = v.pipe(
  v.array(warningSchema),
  v.check(
    (warnings) =>
      new Set(warnings).size === warnings.length &&
      warnings.every(
        (warning, index) =>
          index === 0 ||
          warningOrder(warnings[index - 1]!) < warningOrder(warning),
      ),
  ),
)

const previewSchema = v.pipe(
  v.strictObject({
    digest,
    can_apply: v.literal(true),
    counts: countsSchema,
    warnings: warningsSchema,
  }),
  v.transform((preview): ConfigTransferPreview => ({
    digest: preview.digest,
    canApply: preview.can_apply,
    counts: preview.counts,
    warnings: preview.warnings,
  })),
)

const applyResultSchema = v.pipe(
  v.strictObject({ applied: v.literal(true), counts: countsSchema }),
  v.transform((result): ConfigTransferApplyResult => ({
    applied: result.applied,
    counts: result.counts,
  })),
)

const parsePreview: Decoder<ConfigTransferPreview> = decode(previewSchema)
const parseApplyResult: Decoder<ConfigTransferApplyResult> =
  decode(applyResultSchema)

const warningOrder = (warning: ConfigTransferWarning): number =>
  [
    'custom_sources_require_recreation',
    'devices_require_credentials',
    'automatic_delivery_disabled',
    'outputs_require_publication',
  ].indexOf(warning)

export const parseConfigTransferDocument = (
  textContent: string,
): ConfigTransferDocument => {
  let parsed: unknown
  try {
    parsed = JSON.parse(textContent)
  } catch {
    throw new RoutevaneAPIError('invalid config document', 0)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new RoutevaneAPIError('invalid config document', 0)
  }
  return textContent as ConfigTransferDocument
}
