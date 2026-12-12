/**
 * Contract test for POST /api/v1/age-confirmation (hitly-net/hitly#335):
 * same-origin JSON only, address-keyed rate limit, and a signed HttpOnly
 * cookie that the user-create hook verifies on the social sign-up callback.
 * The cookie it mints must round-trip through verifyAgeConfirmCookie.
 */

import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { handleAgeConfirmation } from './age-confirmation-route'
import {
  AGE_CONFIRM_COOKIE,
  AGE_CONFIRM_COOKIE_TTL_SECONDS,
  verifyAgeConfirmCookie,
} from './age-confirmation'
import { appOwnOrigin } from './cors'
import { setRestLimitAcquireOverrideForTests } from './rest-limit'
import { resolveAuthSecret } from './auth-secret'

const ORIGIN = appOwnOrigin() ?? 'http://localhost:3001'

function post(body: unknown, opts: { origin?: string | null; contentType?: string } = {}): Request {
  const headers: Record<string, string> = {}
  const contentType = opts.contentType ?? 'application/json'
  if (contentType) headers['content-type'] = contentType
  const origin = opts.origin === undefined ? ORIGIN : opts.origin
  if (origin) headers.origin = origin
  return new Request(`${ORIGIN}/api/v1/age-confirmation`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function setCookie(response: Response): string {
  const cookie = response.headers.get('set-cookie')
  assert.ok(cookie, 'the response sets a cookie')
  return cookie
}

describe('POST /api/v1/age-confirmation', () => {
  afterEach(() => setRestLimitAcquireOverrideForTests(null))

  it('tick: sets a signed HttpOnly SameSite=Lax cookie the server hook accepts', async () => {
    const response = await handleAgeConfirmation(post({ confirmed: true }))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true })
    const cookie = setCookie(response)
    assert.ok(cookie.startsWith(`${AGE_CONFIRM_COOKIE}=`))
    assert.match(cookie, /HttpOnly/)
    assert.match(cookie, /SameSite=Lax/)
    assert.match(cookie, /Path=\//)
    assert.match(cookie, new RegExp(`Max-Age=${AGE_CONFIRM_COOKIE_TTL_SECONDS}`))
    const value = decodeURIComponent(cookie.split(';')[0].slice(AGE_CONFIRM_COOKIE.length + 1))
    assert.ok(verifyAgeConfirmCookie(value, resolveAuthSecret()), 'the minted cookie verifies server-side')
  })

  it('untick: clears the cookie (Max-Age=0, empty value)', async () => {
    const response = await handleAgeConfirmation(post({ confirmed: false }))
    assert.equal(response.status, 200)
    const cookie = setCookie(response)
    assert.match(cookie, new RegExp(`${AGE_CONFIRM_COOKIE}=`))
    assert.match(cookie, /Max-Age=0/)
    assert.equal(decodeURIComponent(cookie.split(';')[0].slice(AGE_CONFIRM_COOKIE.length + 1)), '')
  })

  it('rejects a cross-site origin with 403 and sets no cookie', async () => {
    const response = await handleAgeConfirmation(post({ confirmed: true }, { origin: 'https://evil.example' }))
    assert.equal(response.status, 403)
    assert.equal(response.headers.get('set-cookie'), null)
  })

  it('rejects non-JSON content types with 415', async () => {
    const response = await handleAgeConfirmation(post({ confirmed: true }, { contentType: 'text/plain' }))
    assert.equal(response.status, 415)
    assert.equal(response.headers.get('set-cookie'), null)
  })

  it('rejects a non-boolean confirmed with 400', async () => {
    for (const body of [{}, { confirmed: 'true' }, { confirmed: 1 }, { confirmed: null }]) {
      const response = await handleAgeConfirmation(post(body))
      assert.equal(response.status, 400)
      assert.equal(response.headers.get('set-cookie'), null)
    }
  })

  it('is rate-limited (429 passes through before any cookie is minted)', async () => {
    setRestLimitAcquireOverrideForTests(() => ({ allowed: false, retryAfterMs: 7_000, count: 999 }))
    const response = await handleAgeConfirmation(post({ confirmed: true }))
    assert.equal(response.status, 429)
    assert.equal(response.headers.get('set-cookie'), null)
  })

  it('marks the cookie Secure when the deployment is production', async () => {
    const response = await handleAgeConfirmation(post({ confirmed: true }), { secure: true })
    assert.match(setCookie(response), /Secure/)
  })

  it('honours the injectable secret for the Secure flag', async () => {
    const response = await handleAgeConfirmation(post({ confirmed: true }), { secure: false })
    assert.doesNotMatch(setCookie(response), /Secure/)
  })
})
