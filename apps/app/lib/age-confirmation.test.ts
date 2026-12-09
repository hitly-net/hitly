import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  AGE_CONFIRM_COOKIE,
  AGE_CONFIRM_COOKIE_TTL_SECONDS,
  AGE_CONFIRM_ERROR,
  AGE_CONFIRM_MIN,
  ageConfirmCookiePresent,
  checkAgeConfirmation,
  createAgeConfirmCookieValue,
  isAgeConfirmedByBody,
  readCookieHeaderFromAuthContext,
  requireAgeConfirmation,
  verifyAgeConfirmCookie,
} from './age-confirmation'

/**
 * Server-side enforcement of the 13-or-over self-certification
 * (hitly-net/hitly#335). Accepted signals: a strict `ageConfirmed: true`
 * request body, or a valid short-lived signed confirmation cookie (the
 * social sign-up carry-through). Everything else must fail closed.
 */

const SECRET = 'test-secret-value-for-age-confirmation-32ch'
const NOW = new Date('2026-12-08T12:00:00Z')

describe('age confirmation constants', () => {
  it('uses the minimum age and message from the Legal decision', () => {
    assert.equal(AGE_CONFIRM_MIN, 13)
    assert.equal(AGE_CONFIRM_ERROR, 'Confirm that you are 13 or over to create an account.')
    assert.equal(AGE_CONFIRM_COOKIE, 'hitly_age_confirm')
    assert.equal(AGE_CONFIRM_COOKIE_TTL_SECONDS, 900)
  })
})

describe('isAgeConfirmedByBody', () => {
  it('accepts only the exact boolean true', () => {
    assert.equal(isAgeConfirmedByBody({ ageConfirmed: true }), true)
  })

  it('rejects missing, falsy, and lookalike values', () => {
    for (const body of [
      undefined,
      null,
      {},
      { ageConfirmed: false },
      { ageConfirmed: 'true' },
      { ageConfirmed: 1 },
      { ageConfirmed: 'yes' },
      [],
      'true',
    ]) {
      assert.equal(isAgeConfirmedByBody(body), false, `expected ${JSON.stringify(body)} rejected`)
    }
  })
})

describe('signed confirmation cookie', () => {
  it('round-trips a freshly minted value', () => {
    const value = createAgeConfirmCookieValue(SECRET, NOW)
    assert.equal(verifyAgeConfirmCookie(value, SECRET, NOW), true)
  })

  it('rejects tampered payloads and signatures', () => {
    const value = createAgeConfirmCookieValue(SECRET, NOW)
    const [exp, sig] = value.split('.')
    assert.equal(verifyAgeConfirmCookie(`${Number(exp) + 3600}.${sig}`, SECRET, NOW), false)
    assert.equal(verifyAgeConfirmCookie(`${exp}.${'0'.repeat(sig.length)}`, SECRET, NOW), false)
    assert.equal(verifyAgeConfirmCookie(`${exp}`, SECRET, NOW), false)
    assert.equal(verifyAgeConfirmCookie('', SECRET, NOW), false)
    assert.equal(verifyAgeConfirmCookie(undefined, SECRET, NOW), false)
  })

  it('rejects values signed with another secret', () => {
    const value = createAgeConfirmCookieValue('another-secret-value-for-age-confirm-32c', NOW)
    assert.equal(verifyAgeConfirmCookie(value, SECRET, NOW), false)
  })

  it('rejects expired values but accepts values inside the TTL', () => {
    const value = createAgeConfirmCookieValue(SECRET, NOW)
    const insideTtl = new Date(NOW.getTime() + (AGE_CONFIRM_COOKIE_TTL_SECONDS - 1) * 1000)
    const expired = new Date(NOW.getTime() + AGE_CONFIRM_COOKIE_TTL_SECONDS * 1000)
    assert.equal(verifyAgeConfirmCookie(value, SECRET, insideTtl), true)
    assert.equal(verifyAgeConfirmCookie(value, SECRET, expired), false)
  })
})

describe('ageConfirmCookiePresent', () => {
  it('finds the confirmation cookie among other cookies', () => {
    const value = createAgeConfirmCookieValue(SECRET, NOW)
    const header = `other=1; ${AGE_CONFIRM_COOKIE}=${encodeURIComponent(value)}; hitly-workspace-id=abc`
    assert.equal(ageConfirmCookiePresent(header, SECRET, NOW), true)
  })

  it('is false without the cookie, with a bad value, or with no header', () => {
    assert.equal(ageConfirmCookiePresent(undefined, SECRET, NOW), false)
    assert.equal(ageConfirmCookiePresent('other=1', SECRET, NOW), false)
    assert.equal(ageConfirmCookiePresent(`${AGE_CONFIRM_COOKIE}=garbage`, SECRET, NOW), false)
    assert.equal(ageConfirmCookiePresent(`x${AGE_CONFIRM_COOKIE}=1`, SECRET, NOW), false)
  })
})

describe('readCookieHeaderFromAuthContext', () => {
  it('reads the cookie header from a Headers instance', () => {
    const context = { headers: new Headers({ cookie: 'a=1; b=2' }) }
    assert.equal(readCookieHeaderFromAuthContext(context), 'a=1; b=2')
  })

  it('reads from a plain-object header bag, case-insensitively', () => {
    assert.equal(readCookieHeaderFromAuthContext({ headers: { Cookie: 'a=1' } }), 'a=1')
    assert.equal(readCookieHeaderFromAuthContext({ headers: { cookie: 'b=2' } }), 'b=2')
  })

  it('prefers the request headers when present', () => {
    const context = {
      request: { headers: new Headers({ cookie: 'from-request=1' }) },
      headers: new Headers({ cookie: 'from-context=2' }),
    }
    assert.equal(readCookieHeaderFromAuthContext(context), 'from-request=1')
  })

  it('returns null outside a request (fail closed)', () => {
    assert.equal(readCookieHeaderFromAuthContext(null), null)
    assert.equal(readCookieHeaderFromAuthContext(undefined), null)
    assert.equal(readCookieHeaderFromAuthContext({}), null)
    assert.equal(readCookieHeaderFromAuthContext({ headers: undefined }), null)
  })
})

describe('requireAgeConfirmation', () => {
  it('passes on the body signal alone', () => {
    assert.doesNotThrow(() =>
      requireAgeConfirmation({ body: { ageConfirmed: true }, cookieHeader: null }, SECRET, NOW),
    )
  })

  it('passes on a valid cookie alone (social sign-up, GET with no body)', () => {
    const value = createAgeConfirmCookieValue(SECRET, NOW)
    assert.doesNotThrow(() =>
      requireAgeConfirmation(
        { body: undefined, cookieHeader: `${AGE_CONFIRM_COOKIE}=${value}` },
        SECRET,
        NOW,
      ),
    )
  })

  it('rejects with 400 when neither signal is valid', () => {
    for (const signals of [
      { body: undefined, cookieHeader: null },
      { body: { ageConfirmed: 'true' }, cookieHeader: null },
      { body: { ageConfirmed: false }, cookieHeader: `${AGE_CONFIRM_COOKIE}=tampered` },
    ]) {
      assert.throws(
        () => requireAgeConfirmation(signals, SECRET, NOW),
        (error: { status?: number; message?: string }) => {
          assert.equal(error.status, 400)
          assert.equal(error.message, AGE_CONFIRM_ERROR)
          return true
        },
      )
    }
  })

  it('checkAgeConfirmation mirrors requireAgeConfirmation', () => {
    assert.equal(checkAgeConfirmation({ body: { ageConfirmed: true }, cookieHeader: null }, SECRET, NOW), true)
    assert.equal(checkAgeConfirmation({ body: {}, cookieHeader: null }, SECRET, NOW), false)
  })
})
