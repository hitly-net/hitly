/**
 * LIVE proof that the sign-in gate covers the GET mint path (issue #336):
 * the OAuth callback is the one mounted route whose session is minted on a
 * GET, so these leaves drive the real social pipeline — sign-in request,
 * state cookie, code exchange, mint — through the exported GET of
 * app/api/auth/[...all]. A suspended account's callback is refused with the
 * neutral redirect, carries no session cookie, and leaves no session row;
 * an active account's identical callback still mints, which is what keeps
 * the refusal meaningful rather than a vacuous pass.
 *
 * The provider is a test double wired into the edition's server-side
 * provider config BEFORE Better Auth initialises (the auth instance is
 * created on first use, and this module's top level runs after the imports
 * below): the code exchange answers from a local fetch stub and the profile
 * is returned directly, so no OAuth traffic ever leaves the process.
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
import { sessions, users } from '@hitly/db/schema'
import { socialProviders } from '@hitly/cloud/auth/providers'
import { GET as authGet, POST as authPost } from '../app/api/auth/[...all]/route'
import { auth } from './auth'
import { db, pool } from './db'
import { signUpEmail } from './test-signup-email'
import { newId } from './ids'
import { suspendUserById } from './user-suspension'

if (!db || !auth) throw new Error('DATABASE_URL and BETTER_AUTH_SECRET required for tests')
const database = db
const authApi = auth.api

// The edition's provider map is passed to Better Auth by reference and read
// when the auth instance is first used — which is in the tests below, after
// this mutation. Nothing else may touch `auth` before this line runs.
const TEST_EMAIL_DOMAIN = 'social-gate-live.example.com'
const APP_URL = process.env.BETTER_AUTH_URL ?? 'http://localhost:3001'
const PASSWORD = 'correct-horse-battery'
const ACTOR = 'gate-social-actor'
const run = newId('t').slice(-10)

// The profile the fake provider reports for the account under test. Each
// sign-in attempt sets this immediately before the callback runs.
let pendingSocialEmail = ''

socialProviders.google = {
  clientId: 'test-google-client',
  clientSecret: 'test-google-secret',
  // The token stub returns no id token; skip Google's JWT checks and hand
  // back the profile directly.
  disableIdTokenSignIn: true,
  verifyIdToken: async () => true,
  getUserInfo: async () => ({
    user: {
      // Unique subject per attempt: findOAuthUser also matches by account
      // id, so a shared subject would resolve to whoever linked first.
      id: `google-test-subject-${pendingSocialEmail}`,
      name: 'Social Gate Tester',
      email: pendingSocialEmail,
      emailVerified: true,
    },
    data: {},
  }),
}

const originalFetch = globalThis.fetch
const googleTokenEndpoint = 'https://oauth2.googleapis.com/token'
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (url.startsWith(googleTokenEndpoint)) {
    return new Response(
      JSON.stringify({ access_token: 'test-access-token', token_type: 'Bearer', expires_in: 3600 }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }
  throw new Error(`social gate test tried to reach the network: ${url}`)
}) as typeof fetch

const createdUserIds: string[] = []

async function makeUser(label: string): Promise<{ id: string; email: string }> {
  const email = `${label}-${run}@${TEST_EMAIL_DOMAIN}`
  await signUpEmail(authApi, {
    body: { email, password: PASSWORD, name: `User ${label}`, ageConfirmed: true },
  })
  // Social account linking requires the local account's email to be
  // verified (Better Auth's requireLocalEmailVerified) — the flow under
  // test targets accounts whose owner actually verified their address.
  await database.update(users).set({ emailVerified: true }).where(eq(users.email, email))
  const rows = await database.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  const user = rows[0]
  if (!user) throw new Error(`sign-up did not store ${email}`)
  createdUserIds.push(user.id)
  return { id: user.id, email }
}

/** Start the OAuth flow through the exported POST; return the provider url and state cookies. */
async function startSocialSignIn(email: string): Promise<{ url: string; cookie: string }> {
  pendingSocialEmail = email
  const response = await authPost(
    new Request(`${APP_URL}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { origin: APP_URL, 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'google', callbackURL: '/dashboard' }),
    }),
  )
  assert.equal(response.status, 200, 'starting a social sign-in must succeed')
  const { url } = (await response.json()) as { url?: string }
  if (!url) throw new Error('social sign-in did not return a provider url')
  const cookie = response.headers
    .getSetCookie()
    .map((entry) => entry.split(';')[0])
    .join('; ')
  if (!cookie) throw new Error('social sign-in stored no state cookie')
  return { url, cookie }
}

/** Complete the flow through the exported GET — the route-level mint path. */
async function completeSocialCallback(start: { url: string; cookie: string }): Promise<Response> {
  const state = new URL(start.url).searchParams.get('state')
  assert.ok(state, 'the provider url must carry the state parameter')
  return authGet(
    new Request(
      `${APP_URL}/api/auth/callback/google?code=test-authorization-code&state=${encodeURIComponent(state)}`,
      { method: 'GET', headers: { origin: APP_URL, cookie: start.cookie } },
    ),
  )
}

function sessionCookieCount(response: Response): number {
  return response.headers
    .getSetCookie()
    .filter((cookie) => cookie.startsWith('better-auth.session_token=') && !/max-age=0/.test(cookie)).length
}

async function sessionCount(userId: string): Promise<number> {
  const rows = await database.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId))
  return rows.length
}

after(async () => {
  globalThis.fetch = originalFetch
  for (const id of createdUserIds) await database.delete(users).where(eq(users.id, id))
  await pool?.end()
})

describe('suspension gate on the GET mint path (OAuth callback)', () => {
  it('T355-L1: the exported GET mints a real session for an active account', async () => {
    const target = await makeUser('social-active')
    const start = await startSocialSignIn(target.email)
    const admitted = await completeSocialCallback(start)
    // The mint must be real, or every refusal below would be vacuous.
    assert.equal(admitted.status, 302, 'a completed callback redirects to the callback url')
    // Better Auth echoes the relative callbackURL; the browser resolves it
    // against the app origin, which is where the session cookie is scoped.
    assert.equal(admitted.headers.get('location'), '/dashboard')
    assert.equal(sessionCookieCount(admitted), 1, 'the callback must mint a session cookie')
    assert.ok((await sessionCount(target.id)) >= 1, 'the callback must store a session row')
  })

  it('refuses a suspended account at the callback: neutral redirect, no cookie, no session row', async () => {
    const target = await makeUser('social-suspended')
    const suspended = await suspendUserById(ACTOR, target.id, 'child_safety', { database, audit: async () => {} })
    assert.deepEqual(suspended, { ok: true, changed: true })

    const start = await startSocialSignIn(target.email)
    const refused = await completeSocialCallback(start)
    assert.equal(refused.status, 302, 'a refused callback keeps the redirect shape')
    assert.equal(refused.headers.get('location'), `${APP_URL}/login?suspended=1`)
    assert.equal(sessionCookieCount(refused), 0, 'no session cookie may reach the suspended caller')
    assert.equal(await sessionCount(target.id), 0, 'the minted session must not survive')
  })

  it('refuses even when the session was minted before the account was suspended', async () => {
    // Sign in normally, suspend with the session alive, then run the social
    // callback: whatever the callback mints, it must not survive either.
    const target = await makeUser('social-after')
    const first = await startSocialSignIn(target.email)
    const minted = await completeSocialCallback(first)
    assert.equal(sessionCookieCount(minted), 1)

    const suspended = await suspendUserById(ACTOR, target.id, 'child_safety', { database, audit: async () => {} })
    assert.deepEqual(suspended, { ok: true, changed: true })
    assert.equal(await sessionCount(target.id), 0, 'suspension itself revokes live sessions')

    const start = await startSocialSignIn(target.email)
    const refused = await completeSocialCallback(start)
    assert.equal(refused.status, 302)
    assert.equal(refused.headers.get('location'), `${APP_URL}/login?suspended=1`)
    assert.equal(sessionCookieCount(refused), 0)
    assert.equal(await sessionCount(target.id), 0)
  })
})
