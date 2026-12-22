import { createHmac, timingSafeEqual } from 'node:crypto'
import { TIMESTAMP_MAX_SKEW_SECONDS } from './sign.ts'

/**
 * Registered-callback authentication (issue #222).
 *
 * An operator registers a webhook URL + secret once in Project settings →
 * Callbacks; every delivery to that EXACT URL is then authenticated with the
 * configured scheme, so origins never pass a secret per request. The registry
 * lives on the tenant-encrypted project credentials bag
 * (`credentials.registeredCallbacks`), which the host already hands to
 * `resume()` / `deliverHttpLifecycleEvent()` — resolution therefore happens at
 * delivery time, and an unregistered `callback_url` keeps the pre-#222
 * behaviour (no auth beyond the HITLy signature headers).
 *
 * The secret is used ONLY to build headers: it never enters a request body, a
 * log line, or a resumeData echo.
 */

/** Supported callback authentication schemes. */
export const CALLBACK_AUTH_MODES = ['bearer', 'standard-webhooks', 'hub-signature-256'] as const
export type CallbackAuthMode = (typeof CALLBACK_AUTH_MODES)[number]

export function isCallbackAuthMode(value: unknown): value is CallbackAuthMode {
  return typeof value === 'string' && (CALLBACK_AUTH_MODES as readonly string[]).includes(value)
}

/** One row of `credentials.registeredCallbacks`. */
export interface RegisteredCallback {
  id: string
  url: string
  authMode: CallbackAuthMode
  /** Write-only: never returned by the API or rendered after save. */
  secret: string
  createdAt?: number
  /**
   * Operator opt-in (issue #158): when a request arrives WITHOUT a
   * `callback_url`, its decisions are delivered to every registered callback
   * that set this true, each signed with that entry's own secret. Off by
   * default — a stored row without the field is treated as `false`.
   */
  receiveDecisionsWithoutCallbackUrl?: boolean
}

/** Standard Webhooks verification headers. */
export const HEADER_WEBHOOK_ID = 'webhook-id'
export const HEADER_WEBHOOK_TIMESTAMP = 'webhook-timestamp'
export const HEADER_WEBHOOK_SIGNATURE = 'webhook-signature'
/** GitHub-style webhook signature header. */
export const HEADER_HUB_SIGNATURE_256 = 'x-hub-signature-256'

/** Standard Webhooks signature version tag used in `webhook-signature`. */
export const STANDARD_WEBHOOKS_SIGNATURE_VERSION = 'v1'

/** Prefix of a Standard Webhooks endpoint secret (`whsec_<base64>`). */
export const STANDARD_WEBHOOKS_SECRET_PREFIX = 'whsec_'

/** Minimum decoded key length for a Standard Webhooks secret (bytes). */
export const STANDARD_WEBHOOKS_MIN_KEY_BYTES = 16

/**
 * Registry parse: tolerant by design. A malformed row must not disable the
 * project's other callbacks or throw inside the delivery path, so bad entries
 * are dropped rather than repaired.
 */
export function parseRegisteredCallbacks(credentials: Record<string, unknown> | undefined): RegisteredCallback[] {
  const bag = credentials?.registeredCallbacks
  if (!Array.isArray(bag)) return []
  const out: RegisteredCallback[] = []
  for (const item of bag) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const url = typeof record.url === 'string' ? record.url.trim() : ''
    const secret = typeof record.secret === 'string' ? record.secret.trim() : ''
    if (!url || !secret || !isCallbackAuthMode(record.authMode)) continue
    const createdAt = typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : undefined
    out.push({
      id: typeof record.id === 'string' && record.id.trim() ? record.id.trim() : '',
      url,
      authMode: record.authMode,
      secret,
      ...(createdAt === undefined ? {} : { createdAt }),
      // Fail-closed: only a literal `true` opts in. Anything else — missing
      // (legacy row), null, a string — keeps the entry off, so a pre-#158 row
      // never starts receiving no-callback decisions on its own.
      ...(record.receiveDecisionsWithoutCallbackUrl === true
        ? { receiveDecisionsWithoutCallbackUrl: true }
        : {}),
    })
  }
  return out
}

/**
 * Registered callbacks opted in to receive decisions for requests that arrived
 * WITHOUT a `callback_url` (issue #158). Built on the tolerant registry parse,
 * so a malformed row is dropped rather than thrown, and only entries whose
 * `receiveDecisionsWithoutCallbackUrl` is `true` are returned — an empty array
 * means the delivery path must make zero outbound calls, exactly as before.
 */
export function selectRegisteredCallbacksForDecisionFanout(
  credentials: Record<string, unknown> | undefined,
): RegisteredCallback[] {
  return parseRegisteredCallbacks(credentials).filter(
    (entry) => entry.receiveDecisionsWithoutCallbackUrl === true,
  )
}

/**
 * URL comparison key for registry matching.
 *
 * Deliberately trim-only: the operator registers the URL their receiver told
 * them about, and the origin sends that same string. Normalizing (dropping the
 * fragment, lowercasing the host, …) would make `https://x/h#a` authorize
 * `https://x/h`, so matching stays exact and fail-closed.
 */
export function normalizeCallbackUrl(url: string): string {
  return url.trim()
}

/**
 * Find the registered callback for this exact delivery URL, if any. Returns
 * undefined for an unregistered URL — the delivery then proceeds with the
 * legacy behaviour (HITLy signature headers only).
 */
export function matchRegisteredCallback(
  credentials: Record<string, unknown> | undefined,
  resumeUrl: string | undefined,
): RegisteredCallback | undefined {
  if (!resumeUrl) return undefined
  const target = normalizeCallbackUrl(resumeUrl)
  if (!target) return undefined
  return parseRegisteredCallbacks(credentials).find((entry) => normalizeCallbackUrl(entry.url) === target)
}

/**
 * Decode a Standard Webhooks endpoint secret to its key bytes.
 *
 * The spec keys the HMAC with the BASE64-DECODED secret (not the utf8 text),
 * so a `whsec_`-prefixed value must be decoded rather than used raw — using it
 * raw produces signatures every spec-compliant receiver rejects. Throws when
 * the remainder is not base64 or decodes to a too-short key.
 */
export function standardWebhookKeyBytes(secret: string): Buffer {
  const trimmed = secret.trim()
  const body = trimmed.startsWith(STANDARD_WEBHOOKS_SECRET_PREFIX)
    ? trimmed.slice(STANDARD_WEBHOOKS_SECRET_PREFIX.length).trim()
    : trimmed
  // Checked after stripping the prefix so a bare `whsec_` reports as empty.
  if (!body) throw new Error('invalid Standard Webhooks secret: empty')
  // Node's base64 decoder skips invalid characters silently, which would yield
  // a wrong key rather than an error; validate the alphabet up front instead.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new Error('invalid Standard Webhooks secret: not base64')
  }
  const key = Buffer.from(body, 'base64')
  if (key.length < STANDARD_WEBHOOKS_MIN_KEY_BYTES) {
    throw new Error(`invalid Standard Webhooks secret: key shorter than ${STANDARD_WEBHOOKS_MIN_KEY_BYTES} bytes`)
  }
  return key
}

/** Base64 HMAC-SHA256 over `<webhook-id>.<timestamp>.<raw body>` (spec canonical string). */
export function standardWebhookSignature(
  secret: string,
  webhookId: string,
  timestampSeconds: number,
  rawBody: string,
): string {
  return createHmac('sha256', standardWebhookKeyBytes(secret))
    .update(`${webhookId}.${timestampSeconds}.${rawBody}`, 'utf8')
    .digest('base64')
}

/**
 * Build the three Standard Webhooks headers. The `webhook-id` is the HITLy
 * event id so receivers dedupe on a single identifier across all headers.
 */
export function buildStandardWebhookHeaders(args: {
  secret: string
  webhookId: string
  rawBody: string
  timestampSeconds?: number
}): Record<string, string> {
  const timestampSeconds = args.timestampSeconds ?? Math.floor(Date.now() / 1000)
  return {
    [HEADER_WEBHOOK_ID]: args.webhookId,
    [HEADER_WEBHOOK_TIMESTAMP]: String(timestampSeconds),
    [HEADER_WEBHOOK_SIGNATURE]: `${STANDARD_WEBHOOKS_SIGNATURE_VERSION},${standardWebhookSignature(
      args.secret,
      args.webhookId,
      timestampSeconds,
      args.rawBody,
    )}`,
  }
}

export type StandardWebhookVerifyResult =
  | { ok: true; timestampSeconds: number }
  | { ok: false; reason: 'missing' | 'bad_timestamp' | 'skew' | 'bad_signature' }

/**
 * Receiver-side verification helper (same algorithm as the send path, so a
 * receiver can check HITLy deliveries with the secret it was given). Accepts
 * the spec's space-delimited multi-signature header (key rotation) and rejects
 * skew beyond the HITLy window.
 */
export function verifyStandardWebhookSignature(input: {
  secret: string
  rawBody: string
  webhookIdHeader: string | null | undefined
  timestampHeader: string | null | undefined
  signatureHeader: string | null | undefined
  nowSeconds?: number
  maxSkewSeconds?: number
}): StandardWebhookVerifyResult {
  const webhookId = input.webhookIdHeader?.trim() ?? ''
  const tsRaw = input.timestampHeader?.trim() ?? ''
  const sigRaw = input.signatureHeader?.trim() ?? ''
  if (!webhookId || !tsRaw || !sigRaw) return { ok: false, reason: 'missing' }
  if (!/^\d+$/.test(tsRaw)) return { ok: false, reason: 'bad_timestamp' }
  const timestampSeconds = Number(tsRaw)
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000)
  const skew = input.maxSkewSeconds ?? TIMESTAMP_MAX_SKEW_SECONDS
  if (Math.abs(now - timestampSeconds) > skew) return { ok: false, reason: 'skew' }

  let expected: string
  try {
    expected = standardWebhookSignature(input.secret, webhookId, timestampSeconds, input.rawBody)
  } catch {
    return { ok: false, reason: 'bad_signature' }
  }
  const expectedBuf = Buffer.from(expected, 'utf8')
  for (const part of sigRaw.split(' ')) {
    const entry = part.trim()
    if (!entry) continue
    const [version, signature] = entry.split(',')
    if (version !== STANDARD_WEBHOOKS_SIGNATURE_VERSION || !signature) continue
    const candidate = Buffer.from(signature, 'utf8')
    if (candidate.length === expectedBuf.length && timingSafeEqual(candidate, expectedBuf)) {
      return { ok: true, timestampSeconds }
    }
  }
  return { ok: false, reason: 'bad_signature' }
}

/** GitHub-style `sha256=<hex>` HMAC-SHA256 over the raw body (secret used as utf8). */
export function hubSignature256(secret: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`
}

export function buildHubSignatureHeaders(args: { secret: string; rawBody: string }): Record<string, string> {
  return { [HEADER_HUB_SIGNATURE_256]: hubSignature256(args.secret, args.rawBody) }
}

export type HubSignatureVerifyResult = { ok: true } | { ok: false; reason: 'missing' | 'bad_signature' }

/** Constant-time verification of the hub signature header. */
export function verifyHubSignature256(input: {
  secret: string
  rawBody: string
  signatureHeader: string | null | undefined
}): HubSignatureVerifyResult {
  const header = input.signatureHeader?.trim() ?? ''
  if (!header) return { ok: false, reason: 'missing' }
  const expected = Buffer.from(hubSignature256(input.secret, input.rawBody), 'utf8')
  const candidate = Buffer.from(header, 'utf8')
  return candidate.length === expected.length && timingSafeEqual(candidate, expected)
    ? { ok: true }
    : { ok: false, reason: 'bad_signature' }
}

export interface RegisteredCallbackAuthHeaders {
  headers: Record<string, string>
  /** True when the scheme owns the `authorization` header (bearer mode). */
  usesAuthorization: boolean
}

/**
 * Headers a registered callback adds to a delivery.
 *
 * Signature modes are ADDITIVE with the HITLy headers: receivers that verify
 * Standard Webhooks / GitHub signatures and receivers that verify `x-hitly-*`
 * both keep working, which is what lets an operator migrate a Grok-style
 * connector to the registered flow without breaking an existing verifier.
 */
export function buildRegisteredCallbackHeaders(args: {
  callback: Pick<RegisteredCallback, 'authMode' | 'secret'>
  eventId: string
  rawBody: string
  timestampSeconds?: number
}): RegisteredCallbackAuthHeaders {
  switch (args.callback.authMode) {
    case 'bearer':
      return { headers: { authorization: `Bearer ${args.callback.secret}` }, usesAuthorization: true }
    case 'standard-webhooks':
      return {
        headers: buildStandardWebhookHeaders({
          secret: args.callback.secret,
          webhookId: args.eventId,
          rawBody: args.rawBody,
          timestampSeconds: args.timestampSeconds,
        }),
        usesAuthorization: false,
      }
    case 'hub-signature-256':
      return { headers: buildHubSignatureHeaders({ secret: args.callback.secret, rawBody: args.rawBody }), usesAuthorization: false }
  }
}
