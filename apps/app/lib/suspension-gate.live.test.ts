/**
 * LIVE suspension-gate tests against real Postgres and the real Better Auth
 * instance, through the app's real auth route (the exported GET/POST of
 * app/api/auth/[...all]): an email/password sign-in is refused while the
 * account is suspended and works again after the lift; a passkey sign-in that
 * has already produced its verified assertion gets its minted session refused
 * too (same pipeline, so the plugin's verification step is represented by the
 * minted response the passkey tests simulate); a suspended user never sees an
 * MFA challenge; and normal auth traffic is left alone.
 *
 * Run with: yarn db:up && yarn db:migrate && yarn workspace @hitly/app test
 */

process.env.HITLY_MAIL_TRANSPORT = 'memory'
process.env.HITLY_SIGNUP_ENABLED = '1'
process.env.HITLY_MFA_ENCRYPTION_KEY ??= 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE='
process.env.HITLY_SECURITY_EVENT_HMAC_KEY ??= 'hg5b-test-hmac-key-0123456789abcdef'

import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { eq } from 'drizzle-orm'
import { base64 } from '@better-auth/utils/base64'
import { passkeys, sessions, userMfa, users } from '@hitly/db/schema'
import { auth } from './auth'
import { db, pool } from './db'
import { signUpEmail } from './test-signup-email'
import { GET as authGet, POST as authPost } from '../app/api/auth/[...all]/route'
import { newId } from './ids'
import { MFA_CHALLENGE_COOKIE } from './mfa'
import { assertionHasUserVerification } from './passkey'
import { gateSuspendedSignIn, SUSPENDED_SIGN_IN_MESSAGE } from './suspension-gate'
import { suspendUserById, unsuspendUserById } from './user-suspension'

if (!db || !auth) throw new Error('DATABASE_URL and BETTER_AUTH_SECRET required for tests')
const database = db
const authApi = auth.api

const APP_URL = process.env.BETTER_AUTH_URL ?? 'http://localhost:3001'
const PASSWORD = 'correct-horse-battery'
const ACTOR = 'gate-actor-1'
const run = newId('t').slice(-10)
const emailDomain = `gate-live-${run}.example.com`

const createdEmails: string[] = []

async function makeUser(label: string): Promise<{ id: string; email: string }> {
  const email = `${label}-${run}@${emailDomain}`
  createdEmails.push(email)
  await signUpEmail(authApi, { body: { email, password: PASSWORD, name: `User ${label}`, ageConfirmed: true } })
  const rows = await database.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  const user = rows[0]
  if (!user) throw new Error(`sign-up did not store ${email}`)
  return { id: user.id, email }
}

/** Sign in through the exported route handler — the exact production pipeline. */
async function signInViaRoute(email: string, password = PASSWORD): Promise<Response> {
  return authPost(
    new Request(`${APP_URL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { origin: APP_URL, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    }),
  )
}

function sessionTokenOf(response: Response): string | null {
  const raw = response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith('better-auth.session_token='))
  if (!raw) return null
  const value = raw.split(';')[0]
  return value.slice('better-auth.session_token='.length) || null
}

async function sessionCount(userId: string): Promise<number> {
  const rows = await database.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId))
  return rows.length
}

async function suspend(userId: string) {
  const result = await suspendUserById(ACTOR, userId, 'child_safety', { database, audit: async () => {} })
  assert.deepEqual(result, { ok: true, changed: true })
}

async function unsuspend(userId: string) {
  const result = await unsuspendUserById(ACTOR, userId, 'support_other', { database, audit: async () => {} })
  assert.deepEqual(result, { ok: true, changed: true })
}

// The fake-authenticator helpers from lib/passkey.live.test.ts: a verified
// assertion (flags bit 0x04 at offset 32) that passes the route's UV pre-check.
function authenticatorData(): string {
  const bytes = new Uint8Array(37)
  bytes[32] = 0b0000_0001 | 0b0000_0100
  return Buffer.from(bytes).toString('base64url')
}

function fakeVerifiedAssertion(credentialID: string) {
  return {
    response: {
      id: credentialID,
      rawId: credentialID,
      type: 'public-key',
      response: {
        clientDataJSON: 'e30',
        authenticatorData: authenticatorData(),
        signature: 'AA',
        userHandle: '',
      },
    },
  }
}

async function insertPasskey(userId: string, credentialID: string) {
  await database.insert(passkeys).values({
    id: newId('pk').slice(0, 36),
    name: 'Gate key',
    publicKey: base64.encode(new Uint8Array([1, 2, 3, 4])),
    userId,
    credentialID,
    counter: 1,
    deviceType: 'singleDevice',
    backedUp: false,
    transports: 'internal',
    aaguid: '00000000-0000-0000-0000-000000000000',
  })
}

after(async () => {
  for (const email of createdEmails) {
    const rows = await database.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
    if (rows[0]) await database.delete(users).where(eq(users.id, rows[0].id))
  }
  await pool?.end()
})

describe('suspension gate at the auth route', () => {
  it('refuses email sign-in while suspended and admits it again after the lift', async () => {
    const target = await makeUser('gate-email')

    const first = await signInViaRoute(target.email)
    assert.equal(first.status, 200, 'a normal sign-in must still work')
    assert.ok(sessionTokenOf(first), 'sign-in must mint a session cookie')
    assert.ok((await sessionCount(target.id)) >= 1)

    await suspend(target.id)

    const refused = await signInViaRoute(target.email)
    assert.equal(refused.status, 403, 'a suspended sign-in must be refused')
    const body = (await refused.json()) as { message?: string; error?: { message?: string } }
    assert.equal(body.message, SUSPENDED_SIGN_IN_MESSAGE)
    assert.equal(body.error?.message, SUSPENDED_SIGN_IN_MESSAGE, 'the neutral Better Auth shape must be kept')
    assert.equal(
      refused.headers.getSetCookie().some((cookie) => cookie.startsWith('better-auth.session_token=') && !/max-age=0/.test(cookie)),
      false,
      'no session cookie may reach the suspended caller',
    )
    assert.equal(await sessionCount(target.id), 0, 'the minted session must not survive')

    await unsuspend(target.id)
    const again = await signInViaRoute(target.email)
    assert.equal(again.status, 200, 'unsuspending must restore sign-in')
    assert.ok(sessionTokenOf(again))
  })

  it('refuses a verified passkey assertion while suspended, and admits it after', async () => {
    const target = await makeUser('gate-passkey')
    const credentialID = `gate-pk-${run}`
    await insertPasskey(target.id, credentialID)

    // A real session to hang the simulated passkey mint on.
    const signedIn = await signInViaRoute(target.email)
    const token = sessionTokenOf(signedIn)
    assert.ok(token, 'sign-in must mint a session cookie')
    assert.ok((await sessionCount(target.id)) >= 1)

    await suspend(target.id)

    const uvSet = fakeVerifiedAssertion(credentialID)
    assert.equal(assertionHasUserVerification(uvSet), true, 'the assertion must pass the UV pre-check')
    const request = new Request(`${APP_URL}/api/auth/passkey/verify-authentication`, {
      method: 'POST',
      headers: { origin: APP_URL, 'content-type': 'application/json' },
      body: JSON.stringify(uvSet),
    })
    // The plugin's verified outcome: the minted session the passkey live
    // tests simulate at the same point of the pipeline.
    const minted = () =>
      new Response(JSON.stringify({ user: { id: target.id }, session: { id: 'ses_gate_pk' } }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': `better-auth.session_token=${token}; Path=/; HttpOnly`,
        },
      })

    const refused = await gateSuspendedSignIn(request, minted())
    assert.equal(refused.status, 403, 'a suspended passkey sign-in must be refused')
    const body = (await refused.json()) as { message?: string }
    assert.equal(body.message, SUSPENDED_SIGN_IN_MESSAGE)
    assert.equal(refused.headers.getSetCookie().length, 0, 'the minted cookie must be dropped')
    assert.equal(await sessionCount(target.id), 0, 'the real session row must be revoked')

    await unsuspend(target.id)
    const admitted = await gateSuspendedSignIn(request, minted())
    assert.equal(admitted.status, 200, 'unsuspending must let the passkey mint through')
  })

  it('never hands a suspended user an MFA challenge', async () => {
    const target = await makeUser('gate-mfa')
    await database.insert(userMfa).values({
      id: newId('mfa').slice(0, 36),
      userId: target.id,
      totpCiphertext: 'placeholder-ciphertext',
      enabled: true,
    })
    await suspend(target.id)

    const refused = await signInViaRoute(target.email)
    assert.equal(refused.status, 403, 'the suspension must be answered before the MFA hold')
    const body = (await refused.json()) as { message?: string; mfaRequired?: boolean }
    assert.equal(body.message, SUSPENDED_SIGN_IN_MESSAGE)
    assert.notEqual(body.mfaRequired, true, 'a suspended user must not be challenged for MFA')
    assert.equal(
      refused.headers.getSetCookie().some((cookie) => cookie.startsWith(`${MFA_CHALLENGE_COOKIE}=`)),
      false,
      'no MFA challenge cookie may be set',
    )
    assert.equal(await sessionCount(target.id), 0)
  })

  it('leaves ordinary auth traffic alone while a different account is suspended', async () => {
    const active = await makeUser('gate-active')
    const suspended = await makeUser('gate-bystander')
    await suspend(suspended.id)

    const signedIn = await signInViaRoute(active.email)
    const cookie = signedIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    const session = await authGet(
      new Request(`${APP_URL}/api/auth/get-session`, { method: 'GET', headers: { origin: APP_URL, cookie } }),
    )
    assert.equal(session.status, 200, 'get-session for an active account must be untouched')
    const body = (await session.json()) as { user?: { id?: string } }
    assert.equal(body.user?.id, active.id)
  })

  it('kills a live bearer token the moment the account is suspended', async () => {
    const target = await makeUser('gate-bearer')
    const signedIn = await signInViaRoute(target.email)
    const token = sessionTokenOf(signedIn)
    assert.ok(token, 'sign-in must mint a session token')

    // The bearer path works while the account is in good standing.
    const before = await authGet(
      new Request(`${APP_URL}/api/auth/get-session`, {
        method: 'GET',
        headers: { origin: APP_URL, authorization: `Bearer ${token}` },
      }),
    )
    const beforeBody = (await before.json()) as { user?: { id?: string } } | null
    assert.equal(beforeBody?.user?.id, target.id, 'a live token must authenticate before suspension')

    await suspend(target.id)

    const after = await authGet(
      new Request(`${APP_URL}/api/auth/get-session`, {
        method: 'GET',
        headers: { origin: APP_URL, authorization: `Bearer ${token}` },
      }),
    )
    const afterBody = (await after.json().catch(() => null)) as { user?: unknown } | null
    assert.ok(!afterBody?.user, 'the suspended token must stop authenticating')
    assert.equal(await sessionCount(target.id), 0, 'suspension must revoke the session row itself')
  })

  it('answers a wrong password on a suspended account exactly as on an active one', async () => {
    const suspended = await makeUser('gate-wrongpw-susp')
    const active = await makeUser('gate-wrongpw-active')
    const activeRefusal = await signInViaRoute(active.email, 'wrong-horse-battery')
    await suspend(suspended.id)
    const suspendedRefusal = await signInViaRoute(suspended.email, 'wrong-horse-battery')

    // The suspended account must not answer differently: no hint that the
    // account exists, still exists, or is suspended.
    assert.equal(suspendedRefusal.status, activeRefusal.status)
    const suspendedBody = await suspendedRefusal.text()
    const activeBody = await activeRefusal.text()
    assert.equal(suspendedBody, activeBody, 'the wrong-password answer must not leak suspension')
    assert.ok(
      !suspendedBody.includes(SUSPENDED_SIGN_IN_MESSAGE),
      'the neutral suspension message is not a wrong-password answer',
    )
  })

  it('T355-G8a-live: unattributable mint deletes the real sessions row behind a signed cookie', async () => {
    // Better Auth writes cookie = encodeURIComponent(token.signature) while
    // the sessions table stores only token. The unattributable path must
    // strip the signature so the DELETE matches.
    const target = await makeUser('gate-unattr')
    const signedIn = await signInViaRoute(target.email)
    assert.equal(signedIn.status, 200)
    const setCookie = signedIn.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith('better-auth.session_token=') && !/max-age=0/i.test(cookie))
    assert.ok(setCookie, 'sign-in must mint a signed session cookie')

    const rawPair = setCookie.split(';')[0] ?? ''
    const encodedValue = rawPair.slice('better-auth.session_token='.length)
    const signedValue = decodeURIComponent(encodedValue)
    assert.ok(signedValue.includes('.'), 'Better Auth cookie value is token.signature')
    assert.notEqual(encodedValue, signedValue, 'the Set-Cookie value is URL-encoded')

    const dbToken = signedValue.split('.')[0]!
    const before = await database
      .select({ id: sessions.id, token: sessions.token })
      .from(sessions)
      .where(eq(sessions.token, dbToken))
    assert.equal(before.length, 1, 'the sessions row must exist under the unsigned token')
    assert.equal(
      (
        await database.select({ id: sessions.id }).from(sessions).where(eq(sessions.token, signedValue))
      ).length,
      0,
      'no sessions row exists under the signed cookie value',
    )

    const minted = new Response(JSON.stringify(null), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'set-cookie': setCookie,
      },
    })
    const out = await gateSuspendedSignIn(
      new Request(`${APP_URL}/api/auth/sign-in/social`, { method: 'POST' }),
      minted,
      { sessionUserOf: async () => null },
    )
    assert.equal(out.status, 500)
    assert.equal(out.headers.get('set-cookie'), null)

    const sessionId = before[0]!.id
    const afterByToken = await database.select({ id: sessions.id }).from(sessions).where(eq(sessions.token, dbToken))
    assert.equal(afterByToken.length, 0, 'the sessions row named by the cookie token must be gone')
    // Signup may have left an earlier session for the same user; the gate only
    // knows the minted cookie's token on this path, so that is what must die.
    const afterById = await database.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId))
    assert.equal(afterById.length, 0, 'the concrete sessions row id from before the revoke must be gone')
  })
})
