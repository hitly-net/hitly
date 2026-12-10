import { NextResponse } from 'next/server'
import { appOwnOrigin } from './cors'
import { applyRestLimit, clientAddressRestSubject } from './rest-limit'
import { resolveAuthSecret } from './auth-secret'
import {
  AGE_CONFIRM_COOKIE,
  AGE_CONFIRM_COOKIE_TTL_SECONDS,
  createAgeConfirmCookieValue,
} from './age-confirmation'

/**
 * POST /api/v1/age-confirmation — sets or clears the signed confirmation
 * cookie that carries the "I confirm I am 13 or over." checkbox across the
 * social sign-up OAuth redirect (the callback is a GET with no body, so the
 * user-create hook cannot see a body flag there; lib/age-confirmation.ts).
 *
 * The cookie is only an evidence carrier for the social redirect: it is
 * HttpOnly, signed, short-lived, and verified server-side at account
 * creation. It is never trusted on its own for anything except proving the
 * box was ticked.
 */

export type AgeConfirmationRouteDeps = {
  /** Injectable so tests can pin the cookie value. */
  createCookieValue?: () => string
  /** Injectable Secure flag (defaults to NODE_ENV === 'production'). */
  secure?: boolean
}

function json(body: unknown, status = 200) {
  const response = NextResponse.json(body, { status })
  response.headers.set('cache-control', 'no-store')
  response.headers.set('referrer-policy', 'no-referrer')
  return response
}

/** Same-origin JSON only, matching the invite routes (lib/invite-routes.ts). */
function rejectCrossSite(request: Request): NextResponse | null {
  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Expected application/json' }, 415)
  }
  const origin = request.headers.get('origin')
  if (origin && origin !== appOwnOrigin()) {
    return json({ error: 'Forbidden' }, 403)
  }
  return null
}

export async function handleAgeConfirmation(
  request: Request,
  deps: AgeConfirmationRouteDeps = {},
): Promise<NextResponse> {
  const blocked = rejectCrossSite(request)
  if (blocked) return blocked

  // Anonymous but address-keyed: minting confirmation cookies must not be
  // free to spray (lib/rest-limit.ts, shared 'write' budget).
  const limited = await applyRestLimit('write', clientAddressRestSubject(request.headers))
  if (limited) return limited

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const confirmed = body?.confirmed
  if (typeof confirmed !== 'boolean') {
    return json({ error: 'Expected a boolean confirmed' }, 400)
  }

  const secure = deps.secure ?? process.env.NODE_ENV === 'production'
  // resolveAuthSecret() is only called when a value is actually minted and
  // never at module load (outside production it falls back to a dev value).
  const value = !confirmed
    ? ''
    : deps.createCookieValue
      ? deps.createCookieValue()
      : createAgeConfirmCookieValue(resolveAuthSecret())
  const cookie =
    `${AGE_CONFIRM_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax` +
    (secure ? '; Secure' : '') +
    `; Max-Age=${confirmed ? AGE_CONFIRM_COOKIE_TTL_SECONDS : 0}`
  const response = json({ ok: true })
  response.headers.append('set-cookie', cookie)
  return response
}
