import { createHmac, timingSafeEqual } from 'node:crypto'
import { APIError } from 'better-auth/api'

/**
 * Server-side enforcement of the "I confirm I am 13 or over." self-
 * certification (hitly-net/hitly#335, Legal review 8 Dec 2026).
 *
 * The confirmation is self-certified: the person ticking the checkbox makes
 * the affirmation; HITLy records that it happened and when, it does not
 * judge its truth. UI disabling is UX only — account creation is rejected
 * here unless a server-verifiable signal arrived:
 *
 *  1. `ageConfirmed: true` in the sign-up request body (email/password and
 *     mobile JSON sign-up, and the invite new-account path, which all reach
 *     the user-create hook through an endpoint context), or
 *  2. a short-lived signed confirmation cookie (social sign-up, whose
 *     callback is a GET with no body; the signup page sets the cookie when
 *     the box is ticked so the assertion survives the OAuth redirect).
 *
 * The timestamp itself is always the server clock, set by the user-create
 * hook (or the invite-accept route for existing accounts) — never a client
 * value.
 */

export const AGE_CONFIRM_MIN = 13
export const AGE_CONFIRM_ERROR = 'Confirm that you are 13 or over to create an account.'
export const AGE_CONFIRM_COOKIE = 'hitly_age_confirm'
export const AGE_CONFIRM_COOKIE_TTL_SECONDS = 15 * 60

/** Prefix mixed into the HMAC so a token signed for another purpose never verifies here. */
const COOKIE_PURPOSE = 'hitly-age-confirm:v1'

/** Strict: only the exact boolean `true` counts. `'true'`, `1`, `'yes'` → not confirmed. */
export function isAgeConfirmedByBody(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    (body as { ageConfirmed?: unknown }).ageConfirmed === true
  )
}

export function createAgeConfirmCookieValue(secret: string, now: Date = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + AGE_CONFIRM_COOKIE_TTL_SECONDS
  return `${exp}.${sign(exp, secret)}`
}

export function verifyAgeConfirmCookie(
  value: unknown,
  secret: string,
  now: Date = new Date(),
): boolean {
  if (typeof value !== 'string') return false
  const [expText, signature] = value.split('.')
  if (!expText || !signature || !/^\d+$/.test(expText)) return false
  const exp = Number(expText)
  if (Math.floor(now.getTime() / 1000) >= exp) return false
  const expected = sign(exp, secret)
  const a = Buffer.from(signature, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

export function ageConfirmCookiePresent(
  cookieHeader: string | null | undefined,
  secret: string,
  now: Date = new Date(),
): boolean {
  if (!cookieHeader) return false
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    if (part.slice(0, eq).trim() !== AGE_CONFIRM_COOKIE) continue
    let raw = part.slice(eq + 1).trim()
    try {
      raw = decodeURIComponent(raw)
    } catch {
      // Cookie values we mint never need decoding; fall through to the raw form.
    }
    return verifyAgeConfirmCookie(raw, secret, now)
  }
  return false
}

/**
 * Pull the raw Cookie header out of a better-auth database-hook endpoint
 * context (`Partial<InputContext & EndpointContext> & { context }`). Returns
 * null when the hook runs outside a request (or the context is missing), so
 * enforcement fails closed.
 */
export function readCookieHeaderFromAuthContext(context: unknown): string | null {
  if (typeof context !== 'object' || context === null) return null
  const ctx = context as {
    request?: { headers?: { get?: (name: string) => string | null } }
    headers?: Headers | Record<string, unknown>
  }
  const fromRequest = ctx.request?.headers?.get?.('cookie')
  if (typeof fromRequest === 'string' && fromRequest.length > 0) return fromRequest
  const headers = ctx.headers
  if (headers instanceof Headers) {
    const value = headers.get('cookie')
    if (value) return value
  } else if (typeof headers === 'object' && headers !== null) {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === 'cookie' && typeof value === 'string' && value.length > 0) {
        return value
      }
    }
  }
  return null
}

export interface AgeConfirmSignals {
  body: unknown
  cookieHeader: string | null
}

export function checkAgeConfirmation(
  signals: AgeConfirmSignals,
  secret: string,
  now: Date = new Date(),
): boolean {
  return isAgeConfirmedByBody(signals.body) || ageConfirmCookiePresent(signals.cookieHeader, secret, now)
}

/** Throws APIError(400) unless the request carries a server-verifiable confirmation. */
export function requireAgeConfirmation(
  signals: AgeConfirmSignals,
  secret: string,
  now: Date = new Date(),
): void {
  if (!checkAgeConfirmation(signals, secret, now)) {
    throw new APIError(400, { message: AGE_CONFIRM_ERROR })
  }
}

function sign(exp: number, secret: string): string {
  return createHmac('sha256', secret).update(`${COOKIE_PURPOSE}.${exp}`).digest('hex')
}
