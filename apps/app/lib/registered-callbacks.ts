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
 * Stored (tenant-encrypted) on projects.credentials, mirroring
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
}

export type RegisteredCallbackInput = { url: string; authMode: string; secret: string }

export type RegisteredCallbackPatch = { url?: string; authMode?: string; secret?: string }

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

function toPublic(entry: StoredRegisteredCallback): RegisteredCallbackPublic {
  return {
    id: entry.id,
    url: entry.url,
    authMode: entry.authMode,
    fingerprint: fingerprintSecret(entry.secret),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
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
  const entry: StoredRegisteredCallback = { id: newCallbackId(), url, authMode, secret, createdAt: now, updatedAt: now }
  await persist(load, [...load.entries, entry])
  await logProjectEvent({
    workspaceId: load.workspaceId,
    projectId,
    type: 'config',
    message: `Registered callback added: ${url} (${authMode})`,
    payload: { url, authMode, fingerprint: fingerprintSecret(secret) },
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
  const secret = patch.secret === undefined || patch.secret.trim() === '' ? current.secret : patch.secret.trim()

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
  const next = [...load.entries]
  next[index] = entry
  await persist(load, next)
  await logProjectEvent({
    workspaceId: load.workspaceId,
    projectId,
    type: 'config',
    message: `Registered callback updated: ${entry.url} (${entry.authMode})`,
    payload: { id: entry.id, url: entry.url, authMode: entry.authMode, fingerprint: fingerprintSecret(entry.secret) },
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
    message: `Registered callback removed: ${entry.url} (${entry.authMode})`,
    payload: { id: entry.id, url: entry.url, authMode: entry.authMode },
  })
  return { ok: true }
}
