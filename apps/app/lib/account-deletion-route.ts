/**
 * The server half of account deletion: the handlers behind
 * /api/session/delete-account*.
 *
 * Rules (PM rulings for HG-5 PR B) and where they are enforced:
 * - WHAT goes and WHAT is anonymised is decided by lib/account-deletion-plan.ts;
 *   this file only executes that plan against Postgres.
 * - Re-auth (current password or a user-verified passkey) mints a single-use
 *   ticket; the delete handler consumes it, so the irreversible call always
 *   follows a fresh proof and can never be replayed.
 * - The typed confirmation is re-checked server-side, never trusted from the UI.
 * - Blockers are re-checked at delete time, not only in the preview, so a
 *   workspace shared or a subscription started after the preview still blocks.
 * - Everything destructive happens inside ONE transaction: either the account
 *   and its rulings land together, or nothing changes.
 * - The account-deleted confirmation and the API-key review notices are sent
 *   only after COMMIT, and never block the reply.
 *
 * Nothing here logs a password, a token or an email address: failures are
 * logged as fixed lines.
 */

import { createHash, randomBytes } from 'node:crypto'
import { and, count, eq } from 'drizzle-orm'
import { NextResponse } from 'next/server'
import { isAPIError } from 'better-auth/api'
import {
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server'
import { base64 } from '@better-auth/utils/base64'
import {
  decisionRecords,
  passkeys,
  projectApiKeys,
  projects,
  verifications,
} from '@hitly/db/schema'
import { auth } from './auth'
import { db } from './db'
import { newId } from './ids'
import { clientAddress } from './client-address'
import { resetCheckClientKey } from './reset-check-limit'
import { sendMail } from './mail'
import { webAuthnRelyingParty } from './webauthn-rp'
import { assertionHasUserVerification } from './passkey'
import {
  blockedWorkspaceMessage,
  planAccountDeletion,
  isDeletionConfirmation,
  resolveSecurityEventHmacKey,
} from './account-deletion-plan'
import {
  DELETION_CHALLENGE_COOKIE,
  DELETION_CHALLENGE_TTL_MS,
  DELETION_TICKET_TTL_MS,
  type DeletionPreview,
} from './account-deletion'
import { DATA_REQUEST_TYPE, findOpenSupportRequests } from './data-request'
import {
  DELETION_CONFIRM_LIMITED_LOG,
  DELETION_REAUTH_LIMITED_LOG,
  deletionConfirmLimiter,
  deletionReauthLimiter,
} from './account-deletion-limit'
import { createSendAccountDeletedEmail, createSendApiKeyReviewNotice } from './account-deletion-emails'
import { collectWorkspaceInputs, executeAccountDeletion } from './account-deletion-core'
import type { MailFn } from './password-reset'

type Database = NonNullable<typeof db>
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0]

// The plan is executed by the shared core (lib/account-deletion-core.ts), so
// an ops delete-by-id and a self-service delete run the identical transaction.
export { ACCOUNT_DELETION_SECURITY_EVENT, ACCOUNT_DELETED_LOG } from './account-deletion-core'

const TICKET_PREFIX = 'account-deletion:ticket:'
const ASSERTION_PREFIX = 'account-deletion:assertion:'
const TICKET_SHAPE = /^[A-Za-z0-9_-]{43}$/

export type DeletionSessionUser = { id: string; email: string; name?: string | null }

export interface DeletionRouteDeps {
  getSessionUser?: (headers: Headers) => Promise<DeletionSessionUser | null>
  verifyPassword?: (headers: Headers, password: string) => Promise<boolean>
  clientKey?: (headers: Headers) => string
  allowReauth?: (key: string) => boolean
  allowConfirm?: (key: string) => boolean
  clientAddressOf?: (headers: Headers) => string | null
  now?: () => number
  database?: Database
  generateAuthenticationOptions?: typeof generateAuthenticationOptions
  verifyAuthenticationResponse?: typeof verifyAuthenticationResponse
  notifyDeleted?: (args: { to: string }) => Promise<void>
  notifyApiKeyReview?: (args: { to: string; workspaceName: string }) => Promise<void>
  /** Mail transport for the default branded notices. */
  sendMail?: MailFn
  log?: (line: string) => void
}

function json(body: unknown, status = 200) {
  const response = NextResponse.json(body, { status })
  response.headers.set('cache-control', 'no-store')
  response.headers.set('referrer-policy', 'no-referrer')
  return response
}

function requireDatabase(database: Database | undefined): Database {
  const resolved = database ?? db
  if (!resolved) throw new Error('DATABASE_URL is not set')
  return resolved
}

function rowId(prefix: string) {
  return newId(prefix).slice(0, 36)
}

/** 256 bits from the OS CSPRNG, base64url (43 characters). */
export function generateDeletionToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashDeletionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function isWellFormedDeletionToken(token: unknown): token is string {
  return typeof token === 'string' && TICKET_SHAPE.test(token)
}

type StoredTicket = { type: 'deletion-ticket'; userId: string }
type StoredAssertion = { type: 'deletion-assertion'; expectedChallenge: string; userId: string }

/**
 * Single-statement consume: DELETE ... RETURNING, so two concurrent requests
 * can never both redeem the same ticket or challenge.
 */
export async function consumeDeletionVerification(
  database: Database,
  identifier: string,
  nowMs: number,
): Promise<Record<string, unknown> | null> {
  const rows = await database.delete(verifications).where(eq(verifications.identifier, identifier)).returning()
  const row = rows[0]
  if (!row || row.expiresAt.getTime() <= nowMs) return null
  try {
    const stored = JSON.parse(row.value) as Record<string, unknown>
    return stored ?? null
  } catch {
    return null
  }
}

async function defaultGetSessionUser(headers: Headers): Promise<DeletionSessionUser | null> {
  if (!auth) return null
  const session = await auth.api.getSession({ headers })
  return session?.user ? { id: session.user.id, email: session.user.email, name: session.user.name } : null
}

async function defaultVerifyPassword(headers: Headers, password: string): Promise<boolean> {
  if (!auth) throw new Error('auth unavailable')
  try {
    const result = (await auth.api.verifyPassword({
      headers,
      body: { password },
      asResponse: true,
    })) as unknown as Response
    return result.status === 200
  } catch (error) {
    if (isAPIError(error)) return false
    throw error
  }
}

type RequestLike = { headers: Headers; json: () => Promise<unknown> }

/** Session + database prelude shared by every handler; fixed-line logging only. */
async function requireSession(
  request: RequestLike,
  deps: DeletionRouteDeps,
): Promise<{ user: DeletionSessionUser; database: Database } | NextResponse> {
  const log = deps.log ?? ((line: string) => console.warn(line))
  const getSessionUser = deps.getSessionUser ?? defaultGetSessionUser
  let user: DeletionSessionUser | null
  try {
    user = await getSessionUser(request.headers)
  } catch (error) {
    log(`[hitly account-deletion] Could not read the session: ${error instanceof Error ? error.name : 'error'}`)
    return json({ error: 'deletion_failed' }, 500)
  }
  if (!user) return json({ error: 'unauthorized' }, 401)
  try {
    return { user, database: requireDatabase(deps.database) }
  } catch {
    log('[hitly account-deletion] Database is not configured')
    return json({ error: 'deletion_failed' }, 500)
  }
}

async function countByWorkspace(database: Database | Tx, workspaceId: string) {
  const projectsRows = await database
    .select({ value: count() })
    .from(projects)
    .where(eq(projects.workspaceId, workspaceId))
  const keysRows = await database
    .select({ value: count() })
    .from(projectApiKeys)
    .where(eq(projectApiKeys.workspaceId, workspaceId))
  const decisionRows = await database
    .select({ value: count() })
    .from(decisionRecords)
    .where(eq(decisionRecords.workspaceId, workspaceId))
  return {
    projects: Number(projectsRows[0]?.value ?? 0),
    apiKeys: Number(keysRows[0]?.value ?? 0),
    decisions: Number(decisionRows[0]?.value ?? 0),
  }
}

// ---------------------------------------------------------------------------
// GET /api/session/delete-account/preview
// ---------------------------------------------------------------------------

/**
 * The confirmation summary for one user, from the plan: which workspaces go
 * with the account (with their project / API-key / decision counts so the user
 * can see the damage), which survive, and whether a blocker refuses the run.
 * Shared by the preview endpoint and the settings page that renders it.
 */
export async function buildDeletionPreview(database: Database, userId: string): Promise<DeletionPreview> {
  const inputs = await collectWorkspaceInputs(database, userId)
  const plan = planAccountDeletion(inputs)

  const deletable: DeletionPreview['deletableWorkspaces'] = []
  for (const workspace of plan.deletableWorkspaces) {
    const counts = await countByWorkspace(database, workspace.id)
    deletable.push({ id: workspace.id, name: workspace.name, ...counts })
  }
  const kept: DeletionPreview['keptWorkspaces'] = []
  for (const workspace of plan.keptWorkspaces) {
    const keys = await database
      .select({ value: count() })
      .from(projectApiKeys)
      .where(eq(projectApiKeys.workspaceId, workspace.id))
    kept.push({
      id: workspace.id,
      name: workspace.name,
      role: workspace.role,
      apiKeys: Number(keys[0]?.value ?? 0),
    })
  }

  return {
    deletableWorkspaces: deletable,
    keptWorkspaces: kept,
    blockedWorkspaces: plan.blockedWorkspaces.map((blocked) => ({
      id: blocked.id,
      name: blocked.name,
      reason: blocked.reason,
      message: blockedWorkspaceMessage(blocked.reason),
    })),
    hasBlocker: plan.hasBlocker,
    pendingDataRequest: (await findOpenSupportRequests(database, userId, DATA_REQUEST_TYPE)).length > 0,
  }
}

/** Server-component entry: the summary for the signed-in user. */
export async function loadDeletionPreview(userId: string, deps: DeletionRouteDeps = {}): Promise<DeletionPreview> {
  return buildDeletionPreview(requireDatabase(deps.database), userId)
}

/**
 * What the confirmation step renders (GET /api/session/delete-account/preview).
 */
export async function handleDeletionPreview(
  request: RequestLike,
  deps: DeletionRouteDeps = {},
): Promise<NextResponse> {
  const log = deps.log ?? ((line: string) => console.warn(line))
  const prepared = await requireSession(request, deps)
  if (prepared instanceof NextResponse) return prepared
  const { user, database } = prepared
  try {
    return json(await buildDeletionPreview(database, user.id))
  } catch (error) {
    log(`[hitly account-deletion] Could not build the preview: ${error instanceof Error ? error.name : 'error'}`)
    return json({ error: 'deletion_failed' }, 500)
  }
}

// ---------------------------------------------------------------------------
// POST /api/session/delete-account/reauth/options  (passkey assertion)
// ---------------------------------------------------------------------------

function setChallengeCookie(response: NextResponse, token: string) {
  const secure = process.env.NODE_ENV === 'production'
  response.cookies.set(DELETION_CHALLENGE_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(DELETION_CHALLENGE_TTL_MS / 1000),
    secure,
  })
}

function expireChallengeCookie(response: NextResponse) {
  const parts = [
    `${DELETION_CHALLENGE_COOKIE}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    'SameSite=Lax',
  ]
  if (process.env.NODE_ENV === 'production') parts.push('Secure')
  response.headers.append('set-cookie', parts.join('; '))
}

function readChallengeCookie(headers: Headers): string {
  const raw = headers.get('cookie') ?? ''
  for (const part of raw.split(';')) {
    const trimmed = part.trim()
    if (!trimmed.startsWith(`${DELETION_CHALLENGE_COOKIE}=`)) continue
    return decodeURIComponent(trimmed.slice(`${DELETION_CHALLENGE_COOKIE}=`.length))
  }
  return ''
}

/**
 * WebAuthn assertion options for the caller's own passkeys. A UV passkey is a
 * valid re-auth for deletion, so the options pin `allowCredentials` to this
 * user's credentials and the challenge is stored hashed, bound to their id,
 * five minutes, single use.
 */
export async function handleDeletionReauthOptions(
  request: RequestLike,
  deps: DeletionRouteDeps = {},
): Promise<NextResponse> {
  const log = deps.log ?? ((line: string) => console.warn(line))
  const prepared = await requireSession(request, deps)
  if (prepared instanceof NextResponse) return prepared
  const { user, database } = prepared
  const now = deps.now ?? Date.now

  try {
    const credentials = await database.select().from(passkeys).where(eq(passkeys.userId, user.id))
    if (credentials.length === 0) return json({ code: 'NO_PASSKEY' }, 400)
    const generate = deps.generateAuthenticationOptions ?? generateAuthenticationOptions
    const rp = webAuthnRelyingParty()
    const options = await generate({
      rpID: rp.rpID,
      userVerification: 'required',
      allowCredentials: credentials.map((credential) => ({ id: credential.credentialID })),
    })
    const token = generateDeletionToken()
    const stored: StoredAssertion = { type: 'deletion-assertion', expectedChallenge: options.challenge, userId: user.id }
    await database.insert(verifications).values({
      id: rowId('del'),
      identifier: `${ASSERTION_PREFIX}${hashDeletionToken(token)}`,
      value: JSON.stringify(stored),
      expiresAt: new Date(now() + DELETION_CHALLENGE_TTL_MS),
    })
    const response = json(options)
    setChallengeCookie(response, token)
    return response
  } catch (error) {
    log(`[hitly account-deletion] Could not start passkey re-auth: ${error instanceof Error ? error.name : 'error'}`)
    return json({ error: 'deletion_failed' }, 500)
  }
}

// ---------------------------------------------------------------------------
// POST /api/session/delete-account/reauth
// ---------------------------------------------------------------------------

function ticketResponse(userId: string, database: Database, nowMs: number): Promise<NextResponse> {
  const ticket = generateDeletionToken()
  const stored: StoredTicket = { type: 'deletion-ticket', userId }
  return database
    .insert(verifications)
    .values({
      id: rowId('del'),
      identifier: `${TICKET_PREFIX}${hashDeletionToken(ticket)}`,
      value: JSON.stringify(stored),
      expiresAt: new Date(nowMs + DELETION_TICKET_TTL_MS),
    })
    .then(() => {
      const response = json({ ok: true, ticket, expiresInSec: Math.floor(DELETION_TICKET_TTL_MS / 1000) })
      expireChallengeCookie(response)
      return response
    })
}

/**
 * Re-auth for the irreversible call. Two accepted methods:
 * - `password`: Better Auth's verifyPassword helper;
 * - `passkey`: a WebAuthn assertion against one of THIS user's credentials,
 *   which must carry the user-verification flag (a UV passkey counts as a
 *   phishing-resistant second factor, so it is a valid re-auth).
 *
 * Either mints a single-use five-minute ticket bound to the user id. A wrong
 * password or a failed/unbound/UV-less assertion changes nothing and answers
 * the same fixed codes; the attempt limiter is spent before any checking.
 */
export async function handleDeletionReauth(
  request: RequestLike,
  deps: DeletionRouteDeps = {},
): Promise<NextResponse> {
  const log = deps.log ?? ((line: string) => console.warn(line))
  const prepared = await requireSession(request, deps)
  if (prepared instanceof NextResponse) return prepared
  const { user, database } = prepared
  const now = deps.now ?? Date.now

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const method = body.method

  const allow = deps.allowReauth ?? deletionReauthLimiter
  const clientKey = deps.clientKey ?? resetCheckClientKey
  if (!allow(clientKey(request.headers))) {
    log(DELETION_REAUTH_LIMITED_LOG)
    return json({ error: 'too_many_attempts' }, 429)
  }

  if (method === 'password') {
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : ''
    if (!currentPassword) return json({ code: 'MISSING_FIELDS' }, 400)
    const verifyPassword = deps.verifyPassword ?? defaultVerifyPassword
    let ok: boolean
    try {
      ok = await verifyPassword(request.headers, currentPassword)
    } catch {
      log('[hitly account-deletion] Password verification failed with an unexpected error')
      return json({ error: 'deletion_failed' }, 500)
    }
    if (!ok) return json({ code: 'INVALID_PASSWORD' }, 400)
    return ticketResponse(user.id, database, now())
  }

  if (method === 'passkey') {
    const attestation = body.response as AuthenticationResponseJSON | undefined
    if (!attestation || typeof attestation !== 'object' || typeof attestation.id !== 'string') {
      return json({ error: 'invalid_response' }, 400)
    }
    // Fail closed BEFORE anything is read: an assertion without the UV flag is
    // not a multi-factor proof and never re-authorises a deletion.
    if (!assertionHasUserVerification(attestation)) {
      return json({ error: 'verification_failed', code: 'USER_VERIFICATION_REQUIRED' }, 400)
    }
    const token = readChallengeCookie(request.headers)
    if (!token) {
      const missing = json({ error: 'challenge_not_found' }, 400)
      expireChallengeCookie(missing)
      return missing
    }
    let stored: StoredAssertion | null = null
    try {
      const consumed = await consumeDeletionVerification(
        database,
        `${ASSERTION_PREFIX}${hashDeletionToken(token)}`,
        now(),
      )
      if (consumed && consumed.type === 'deletion-assertion') stored = consumed as unknown as StoredAssertion
    } catch (error) {
      log(`[hitly account-deletion] Could not consume the assertion challenge: ${error instanceof Error ? error.name : 'error'}`)
      const failed = json({ error: 'deletion_failed' }, 500)
      expireChallengeCookie(failed)
      return failed
    }
    // The challenge is bound to the user: another account's challenge is worth
    // nothing here, and no existence is disclosed either way.
    if (!stored || stored.userId !== user.id) {
      const expired = json({ error: 'challenge_not_found' }, 400)
      expireChallengeCookie(expired)
      return expired
    }

    const credentialRows = await database
      .select()
      .from(passkeys)
      .where(and(eq(passkeys.credentialID, attestation.id), eq(passkeys.userId, user.id)))
      .limit(1)
    const credential = credentialRows[0]
    if (!credential) {
      const rejected = json({ error: 'verification_failed' }, 400)
      expireChallengeCookie(rejected)
      return rejected
    }

    const verify = deps.verifyAuthenticationResponse ?? verifyAuthenticationResponse
    const rp = webAuthnRelyingParty()
    let verified: Awaited<ReturnType<typeof verifyAuthenticationResponse>>
    try {
      verified = await verify({
        response: attestation,
        expectedChallenge: stored.expectedChallenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpID,
        requireUserVerification: true,
        credential: {
          id: credential.credentialID,
          counter: credential.counter,
          publicKey: base64.decode(credential.publicKey),
        },
      })
    } catch {
      const failed = json({ error: 'verification_failed' }, 400)
      expireChallengeCookie(failed)
      return failed
    }
    if (!verified.verified || !verified.authenticationInfo) {
      const failed = json({ error: 'verification_failed' }, 400)
      expireChallengeCookie(failed)
      return failed
    }
    try {
      await database
        .update(passkeys)
        .set({ counter: verified.authenticationInfo.newCounter, lastUsedAt: new Date() })
        .where(eq(passkeys.id, credential.id))
    } catch {
      // Counter sync is best-effort; the proof already succeeded.
    }
    return ticketResponse(user.id, database, now())
  }

  return json({ code: 'MISSING_FIELDS' }, 400)
}

// ---------------------------------------------------------------------------
// POST /api/session/delete-account
// ---------------------------------------------------------------------------

/**
 * The irreversible handler.
 *
 * Guards, in order, all of them re-derived server-side:
 * 1. session, 2. typed confirmation equals DELETE exactly, 3. a fresh,
 * unspent, correctly-bound re-auth ticket, 4. no blocker (sole owner of a
 * shared workspace, active paid subscription). Then one transaction:
 * anonymise decision records, anonymise security events, drop pending email
 * tokens and invites addressed to this user, delete the sole-member
 * workspaces, delete the user. Then, after COMMIT, the confirmation email and
 * the API-key review notices.
 *
 * Idempotent: a repeat call for an account that is already gone answers
 * { ok: true, alreadyDeleted: true } rather than 500.
 */
export async function handleAccountDeletion(
  request: RequestLike,
  deps: DeletionRouteDeps = {},
): Promise<NextResponse> {
  const log = deps.log ?? ((line: string) => console.warn(line))
  const prepared = await requireSession(request, deps)
  if (prepared instanceof NextResponse) return prepared
  const { user, database } = prepared
  const now = deps.now ?? Date.now

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const confirmation = body.confirmation
  const ticket = body.ticket

  if (!isDeletionConfirmation(confirmation)) {
    return json({ error: 'confirmation_required', code: 'CONFIRMATION_MISMATCH' }, 400)
  }
  if (!isWellFormedDeletionToken(ticket)) {
    return json({ error: 'reauth_required', code: 'REAUTH_REQUIRED' }, 412)
  }

  const allow = deps.allowConfirm ?? deletionConfirmLimiter
  const clientKey = deps.clientKey ?? resetCheckClientKey
  if (!allow(clientKey(request.headers))) {
    log(DELETION_CONFIRM_LIMITED_LOG)
    return json({ error: 'too_many_attempts' }, 429)
  }

  const clientAddressOf =
    deps.clientAddressOf ?? ((headers: Headers) => clientAddress(headers) ?? null)

  let stored: StoredTicket | null = null
  try {
    const consumed = await consumeDeletionVerification(database, `${TICKET_PREFIX}${hashDeletionToken(ticket)}`, now())
    if (consumed && consumed.type === 'deletion-ticket') stored = consumed as unknown as StoredTicket
  } catch (error) {
    log(`[hitly account-deletion] Could not consume the re-auth ticket: ${error instanceof Error ? error.name : 'error'}`)
    return json({ error: 'deletion_failed' }, 500)
  }
  // A spent, expired, malformed or foreign ticket is worth nothing.
  if (!stored || stored.userId !== user.id) {
    return json({ error: 'reauth_required', code: 'REAUTH_REQUIRED' }, 412)
  }

  let hmacKey: string
  try {
    hmacKey = resolveSecurityEventHmacKey(process.env)
  } catch {
    // Without a stable HMAC key the ruling "keep the events, anonymised"
    // cannot be honoured, so refuse rather than store a plain id/email.
    log('[hitly account-deletion] No security-event HMAC key configured')
    return json({ error: 'deletion_failed' }, 500)
  }

  const outcome = await executeAccountDeletion(user.id, {
    database,
    hmacKey,
    now,
    log,
    ipAddress: clientAddressOf(request.headers),
  })

  if (!outcome.ok) {
    if (outcome.kind === 'not_found') {
      // Already deleted: the same answer, and nothing left to destroy.
      return json({ ok: true, alreadyDeleted: true })
    }
    if (outcome.kind === 'blocked') {
      const reason = outcome.plan.blockedWorkspaces[0]!.reason
      return json(
        {
          error: 'deletion_blocked',
          code: reason === 'active_subscription' ? 'ACTIVE_SUBSCRIPTION' : 'SOLE_OWNER_OF_SHARED_WORKSPACE',
          message: blockedWorkspaceMessage(reason),
          blockedWorkspaces: outcome.plan.blockedWorkspaces,
        },
        409,
      )
    }
    // This handler passes no resolutions, so the only other outcomes are the
    // core's own refusals; both answer as a plain failure.
    return json({ error: 'deletion_failed' }, 500)
  }
  const { email, recipients } = outcome

  const notifyDeleted =
    deps.notifyDeleted ?? createSendAccountDeletedEmail(deps.sendMail ?? sendMail)
  const notifyApiKeyReview =
    deps.notifyApiKeyReview ?? createSendApiKeyReviewNotice(deps.sendMail ?? sendMail)

  void notifyDeleted({ to: email }).catch(() => {
    log('[hitly account-deletion] Could not queue the deletion confirmation email')
  })
  for (const recipient of recipients) {
    void notifyApiKeyReview({ to: recipient.email, workspaceName: recipient.workspaceName }).catch(() => {
      log('[hitly account-deletion] Could not queue an API-key review notice')
    })
  }

  const response = json({ ok: true, alreadyDeleted: false })
  // The session no longer exists; make the browser forget the cookie too.
  for (const name of ['better-auth.session_token', '__Secure-better-auth.session_token']) {
    response.headers.append('set-cookie', `${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax`)
  }
  expireChallengeCookie(response)
  return response
}

/** Rows the housekeeping sweep may delete: anonymised and past retention only. */
export function isPurgeableSecurityEvent(row: {
  userId: string | null
  retentionExpiresAt: Date | null
  now: number
}): boolean {
  return row.userId === null && row.retentionExpiresAt !== null && row.retentionExpiresAt.getTime() < row.now
}
