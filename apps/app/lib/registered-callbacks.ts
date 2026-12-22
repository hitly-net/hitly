import { createHash, randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { projects } from '@hitly/db/schema'
import { resolveDestinationPolicy } from '@hitly/core/destination-check'
import {
  CALLBACK_AUTH_MODES,
  isCallbackAuthMode,
  normalizeCallbackUrl,
  standardWebhookKeyBytes,
  type CallbackAuthMode,
} from '@hitly/plugin-http'
import { logProjectEvent } from './events'
import { mutationBlockedForProjectStatus } from './project-lifecycle'
import { requireDb, requireTenantWorkspaceId } from './tenant'
import { decodeTenantJson, encodeTenantJson } from './tenant-crypto'

/**
 * Operator-registered callbacks (hitly#222): "Project settings → Callbacks".
 *
 * An operator registers the receiving platform's webhook URL together with the
 * secret that platform already uses, choosing one of three auth modes. When an
 * ask's `callback_url` matches a registered URL EXACTLY, delivery authenticates
 * with that stored secret and no per-request `cb_auth_token` is needed; any
 * other `callback_url` behaves exactly as before. Matching happens at delivery
 * time in @hitly/plugin-http, so registering a callback after the ask was
 * created still works and the secret never touches the approval row.
 *
 * Stored on projects.credentials (encrypted at rest where the edition enables
 * tenant encryption, e.g. HITLy Cloud), mirroring
 * `webhookSigningSecrets` (see lib/webhook-secret.ts):
 *   registeredCallbacks: Array<{ id, url, authMode, secret, createdAt, updatedAt }>
 *
 * The registry lives in the credentials bag on purpose: `publicOriginFields()`
 * is a whitelist, so nothing here is readable through the config API, and the
 * decoded credentials already reach `plugin.resume()` / the lifecycle
 * deliverer — no extra plumbing, no new table, no migration.
 *
 * WRITE-ONLY: this module never hands a stored secret back to a caller. Reads
 * return `RegisteredCallbackPublic` (metadata + a non-reversing fingerprint),
 * so leaking a secret through a projection becomes a type error. Nothing here
 * logs a secret, and no secret goes into a `logProjectEvent` payload.
 */

export const REGISTERED_CALLBACKS_KEY = 'registeredCallbacks'

/**
 * Plain sanity cap on rows per project. Deliberately NOT the reserved
 * `callback_endpoints_per_project` tier limit, which stays unwired (see
 * lib/callback-endpoints-reserved.guard.test.ts).
 */
export const MAX_REGISTERED_CALLBACKS = 20

export const REGISTERED_CALLBACK_ID_PREFIX = 'cb_'

/** Shortest secret we will store: below this a "shared secret" is not a secret. */
export const MIN_REGISTERED_CALLBACK_SECRET_LENGTH = 16

/**
 * Anything outside printable ASCII (S7). A secret is sent verbatim as a header
 * value, so a stored newline or control character could split a request or
 * smuggle a second header, and non-ASCII invites normalisation differences
 * between what we sign and what the receiver checks. None of those are a
 * mystery worth an operator debugging at 2am, so they are rejected at save
 * time. Spaces stay allowed — GitHub's own documented example secret has them.
 */
const SECRET_FORBIDDEN_CHARACTERS = /[^\x20-\x7E]/

export interface StoredRegisteredCallback {
  id: string
  url: string
  authMode: CallbackAuthMode
  /** Never returned by any read in this module. */
  secret: string
  /** Unix seconds. */
  createdAt: number
  /** Unix seconds. */
  updatedAt: number
  /**
   * Operator opt-in: receive decisions for requests created
   * WITHOUT a callback_url. Absent on legacy rows — treated as false.
   */
  receiveDecisionsWithoutCallbackUrl?: boolean
}

/** What every read surface (REST, server actions, UI) gets: no `secret` field. */
export interface RegisteredCallbackPublic {
  id: string
  url: string
  authMode: CallbackAuthMode
  /** sha256(secret) prefix — lets an operator confirm WHICH secret is stored. */
  fingerprint: string
  createdAt: number
  updatedAt: number
  /** Operator opt-in. Always a boolean for API consumers; false by default. */
  receiveDecisionsWithoutCallbackUrl: boolean
}

export type RegisteredCallbackInput = {
  url: string
  authMode: string
  secret: string
  /** Omitted/false = do not receive no-callback decisions (the default). */
  receiveDecisionsWithoutCallbackUrl?: boolean
}

export type RegisteredCallbackPatch = {
  url?: string
  authMode?: string
  secret?: string
  /** Operator opt-in. Omitted = leave unchanged. */
  receiveDecisionsWithoutCallbackUrl?: boolean
}

export type RegisteredCallbackMutation =
  | { ok: true; callback: RegisteredCallbackPublic }
  | { error: string; code?: string; status?: number }

export type RegisteredCallbackRemoval = { ok: true } | { error: string; code?: string; status?: number }

function newCallbackId(): string {
  return `${REGISTERED_CALLBACK_ID_PREFIX}${randomBytes(6).toString('hex')}`
}

function fingerprintSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex').slice(0, 8)
}

/**
 * Human-safe form of a stored URL (S8). A query string is a common place to
 * park an access token (`?token=…`), and userinfo does the same, so neither is
 * ever echoed to a screen or into the project event log: the query collapses
 * to `?***` and userinfo is dropped. Matching still uses the stored URL, so
 * redaction is display-only and cannot change which callback is authenticated.
 */
export function redactCallbackUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    // Stored rows are validated on write, so this is a tampered/legacy row.
    // Show nothing rather than echo an unvalidated string to the UI or a log.
    return '[invalid callback URL]'
  }
  parsed.username = ''
  parsed.password = ''
  let display = `${parsed.origin}${parsed.pathname}`
  if (parsed.search) display += '?***'
  if (parsed.hash) display += '#***'
  return display
}

function toPublic(entry: StoredRegisteredCallback): RegisteredCallbackPublic {
  return {
    id: entry.id,
    url: redactCallbackUrl(entry.url),
    authMode: entry.authMode,
    fingerprint: fingerprintSecret(entry.secret),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    receiveDecisionsWithoutCallbackUrl: entry.receiveDecisionsWithoutCallbackUrl === true,
  }
}

/** Tolerant read: malformed rows and unknown auth modes are dropped, never thrown. */
export function parseStoredRegisteredCallbacks(credentials: Record<string, unknown>): StoredRegisteredCallback[] {
  const bag = credentials[REGISTERED_CALLBACKS_KEY]
  if (!Array.isArray(bag)) return []
  const out: StoredRegisteredCallback[] = []
  for (const item of bag) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    if (typeof record.id !== 'string' || !record.id.trim()) continue
    if (typeof record.url !== 'string' || !record.url.trim()) continue
    if (typeof record.secret !== 'string' || !record.secret.trim()) continue
    if (!isCallbackAuthMode(record.authMode)) continue
    const createdAt = typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : 0
    const updatedAt = typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt) ? record.updatedAt : createdAt
    out.push({
      id: record.id.trim(),
      url: record.url.trim(),
      authMode: record.authMode,
      secret: record.secret,
      createdAt,
      updatedAt,
      // Fail-closed: only a literal `true` opts in (legacy rows are off).
      ...(record.receiveDecisionsWithoutCallbackUrl === true
        ? { receiveDecisionsWithoutCallbackUrl: true }
        : {}),
    })
  }
  return out
}

/** List for the settings UI / REST: metadata only, never the secret. */
export function listRegisteredCallbacks(credentials: Record<string, unknown>): RegisteredCallbackPublic[] {
  return parseStoredRegisteredCallbacks(credentials).map(toPublic)
}

/**
 * Save-time validation, so an operator cannot store a callback their receiver
 * could never verify (a `whsec_` secret that is not base64, a mode nobody
 * recognises, an http:// URL that would send the secret in cleartext).
 * Delivery stays fail-closed regardless — this only keeps garbage out of the
 * registry.
 */
export function validateRegisteredCallback(
  input: RegisteredCallbackInput,
  env: Record<string, string | undefined> = process.env,
): { ok: true } | { error: string } {
  const url = typeof input.url === 'string' ? input.url.trim() : ''
  if (!url) return { error: 'Callback URL is required' }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { error: 'Callback URL must be a valid URL' }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { error: 'Callback URL must be an http or https URL' }
  }
  if (parsed.username || parsed.password) {
    return { error: 'Callback URL must not contain a user name or password' }
  }
  if (parsed.protocol === 'http:') {
    // Cleartext is only acceptable where the destination policy already lets
    // loopback through (dev/self-hosted). Same rule `checkedFetch` applies, so
    // nothing saveable here is something delivery would refuse anyway.
    const policy = resolveDestinationPolicy(env)
    const host = parsed.hostname.toLowerCase()
    const loopbackish = host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1'
    if (!policy.allowPrivate || !loopbackish) {
      return { error: 'Callback URL must use https (http is only allowed for loopback in development)' }
    }
  }

  if (!isCallbackAuthMode(input.authMode)) {
    return { error: `Auth mode must be one of: ${CALLBACK_AUTH_MODES.join(', ')}` }
  }

  const secret = typeof input.secret === 'string' ? input.secret.trim() : ''
  if (!secret) return { error: 'Secret is required' }
  if (secret.length < MIN_REGISTERED_CALLBACK_SECRET_LENGTH) {
    return { error: `Secret must be at least ${MIN_REGISTERED_CALLBACK_SECRET_LENGTH} characters` }
  }
  if (SECRET_FORBIDDEN_CHARACTERS.test(secret)) {
    return {
      error:
        'Secret must contain only printable ASCII — no newlines, control characters or non-ASCII symbols (paste it without surrounding whitespace)',
    }
  }
  if (input.authMode === 'standard-webhooks') {
    try {
      standardWebhookKeyBytes(secret)
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'invalid Standard Webhooks secret' }
    }
  }
  return { ok: true }
}

type LoadedProject = {
  workspaceId: string
  projectId: string
  credentials: Record<string, unknown>
  entries: StoredRegisteredCallback[]
}

async function loadForMutation(
  projectId: string,
): Promise<LoadedProject | { error: string; code?: string; status?: number }> {
  const workspaceId = requireTenantWorkspaceId()
  const database = requireDb()
  const rows = await database
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .limit(1)
  const project = rows[0]
  if (!project) return { error: 'Project not found' }
  const blocked = mutationBlockedForProjectStatus(project.status)
  if (blocked) return { error: blocked.error, code: blocked.code, status: blocked.status }
  const credentials = await decodeTenantJson(workspaceId, project.credentials)
  return { workspaceId, projectId, credentials, entries: parseStoredRegisteredCallbacks(credentials) }
}

async function persist(load: LoadedProject, next: StoredRegisteredCallback[]): Promise<void> {
  const credentials = { ...load.credentials, [REGISTERED_CALLBACKS_KEY]: next }
  await requireDb()
    .update(projects)
    .set({ credentials: await encodeTenantJson(load.workspaceId, credentials), updatedAt: new Date() })
    .where(and(eq(projects.id, load.projectId), eq(projects.workspaceId, load.workspaceId)))
}

/**
 * Register a callback. Rejects unknown modes/secrets, duplicate URLs, and more
 * than MAX_REGISTERED_CALLBACKS rows. The stored secret is the receiving
 * platform's own credential — nothing here generates or displays it.
 */
export async function addRegisteredCallback(
  projectId: string,
  input: RegisteredCallbackInput,
): Promise<RegisteredCallbackMutation> {
  const validated = validateRegisteredCallback(input)
  if ('error' in validated) return { error: validated.error }
  const load = await loadForMutation(projectId)
  if ('error' in load) return load

  const url = normalizeCallbackUrl(input.url)
  const authMode = input.authMode as CallbackAuthMode
  const secret = input.secret.trim()
  if (load.entries.some((entry) => normalizeCallbackUrl(entry.url) === url)) {
    return { error: 'A callback for this URL already exists' }
  }
  if (load.entries.length >= MAX_REGISTERED_CALLBACKS) {
    return { error: `A project can register at most ${MAX_REGISTERED_CALLBACKS} callbacks` }
  }

  const now = Math.floor(Date.now() / 1000)
  const entry: StoredRegisteredCallback = {
    id: newCallbackId(),
    url,
    authMode,
    secret,
    createdAt: now,
    updatedAt: now,
    ...(input.receiveDecisionsWithoutCallbackUrl === true
      ? { receiveDecisionsWithoutCallbackUrl: true }
      : {}),
  }
  await persist(load, [...load.entries, entry])
  await logProjectEvent({
    workspaceId: load.workspaceId,
    projectId,
    type: 'config',
    message: `Registered callback added: ${redactCallbackUrl(url)} (${authMode})`,
    payload: { url: redactCallbackUrl(url), authMode, fingerprint: fingerprintSecret(secret) },
  })
  return { ok: true, callback: toPublic(entry) }
}

/**
 * Update a callback in place. Rotating a secret REPLACES it with no overlap
 * window (unlike webhookSigningSecrets): the secret is the receiving
 * platform's credential, the operator rotates both sides together, and keeping
 * the old one verifiable would only extend exposure.
 */
export async function updateRegisteredCallback(
  projectId: string,
  id: string,
  patch: RegisteredCallbackPatch,
): Promise<RegisteredCallbackMutation> {
  const load = await loadForMutation(projectId)
  if ('error' in load) return load
  const index = load.entries.findIndex((entry) => entry.id === id)
  if (index < 0) return { error: 'Callback not found' }
  const current = load.entries[index]!

  const url = patch.url === undefined ? current.url : patch.url.trim()
  const authMode = patch.authMode === undefined ? current.authMode : (patch.authMode as CallbackAuthMode)
  const newSecret = patch.secret === undefined ? '' : patch.secret.trim()

  // S6: the secret is the credential of a SPECIFIC receiver endpoint under a
  // SPECIFIC scheme. Re-pointing the URL or switching scheme while keeping the
  // stored secret would hand that receiver a credential it was never issued
  // (and, for Bearer, could leak it to a different host entirely), so any real
  // change here must arrive with the secret that endpoint actually uses.
  const urlChanged = normalizeCallbackUrl(url) !== normalizeCallbackUrl(current.url)
  const modeChanged = authMode !== current.authMode
  if ((urlChanged || modeChanged) && !newSecret) {
    return { error: 'Changing the callback URL or auth mode requires a new secret' }
  }
  const secret = newSecret || current.secret

  const validated = validateRegisteredCallback({ url, authMode, secret })
  if ('error' in validated) return { error: validated.error }

  if (load.entries.some((entry, i) => i !== index && normalizeCallbackUrl(entry.url) === normalizeCallbackUrl(url))) {
    return { error: 'A callback for this URL already exists' }
  }

  const entry: StoredRegisteredCallback = {
    ...current,
    url: normalizeCallbackUrl(url),
    authMode,
    secret,
    updatedAt: Math.floor(Date.now() / 1000),
  }
  // Omitted in the patch = leave the operator's existing choice untouched;
  // only the literal true turns the entry on, the literal false stores it as
  // absent (still off, and matches legacy rows). Anything else is a caller
  // bug (the REST and action layers guard first) and is refused, never coerced.
  if (patch.receiveDecisionsWithoutCallbackUrl !== undefined) {
    if (patch.receiveDecisionsWithoutCallbackUrl === true) entry.receiveDecisionsWithoutCallbackUrl = true
    else if (patch.receiveDecisionsWithoutCallbackUrl === false) delete entry.receiveDecisionsWithoutCallbackUrl
    else return { error: 'receiveDecisionsWithoutCallbackUrl must be a boolean' }
  }
  const next = [...load.entries]
  next[index] = entry
  await persist(load, next)
  await logProjectEvent({
    workspaceId: load.workspaceId,
    projectId,
    type: 'config',
    message: `Registered callback updated: ${redactCallbackUrl(entry.url)} (${entry.authMode})`,
    payload: {
      id: entry.id,
      url: redactCallbackUrl(entry.url),
      authMode: entry.authMode,
      fingerprint: fingerprintSecret(entry.secret),
    },
  })
  return { ok: true, callback: toPublic(entry) }
}

export async function removeRegisteredCallback(projectId: string, id: string): Promise<RegisteredCallbackRemoval> {
  const load = await loadForMutation(projectId)
  if ('error' in load) return load
  const entry = load.entries.find((candidate) => candidate.id === id)
  if (!entry) return { error: 'Callback not found' }
  await persist(load, load.entries.filter((candidate) => candidate.id !== id))
  await logProjectEvent({
    workspaceId: load.workspaceId,
    projectId,
    type: 'config',
    message: `Registered callback removed: ${redactCallbackUrl(entry.url)} (${entry.authMode})`,
    payload: { id: entry.id, url: redactCallbackUrl(entry.url), authMode: entry.authMode },
  })
  return { ok: true }
}
