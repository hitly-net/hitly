import { auth } from '@/lib/auth'
import { withNativeAuthOrigin } from '@/lib/cors'
import { isRawAccountDeletePath } from '@/lib/account-deletion'
import { holdPasswordSignInIfMfa } from '@/lib/mfa-sign-in'
import { gateSuspendedSignIn } from '@/lib/suspension-gate'
import { safeReturnPath } from '@/lib/safe-return'
import {
  assertionHasUserVerification,
  isPasskeyPluginAuthenticatePath,
  isPasskeyPluginManagementPath,
  withRequiredUserVerification,
} from '@/lib/passkey'
import { toNextJsHandler } from 'better-auth/next-js'
import { NextResponse } from 'next/server'

function handlers() {
  if (!auth) return null
  return toNextJsHandler(auth)
}

/** Unsafe redirect values are rewritten to the inbox (hitly#367 §1). */
const SAFE_REDIRECT_FALLBACK = '/inbox'

/**
 * better-auth fields that carry a client-supplied post-auth destination.
 * Every occurrence (query and body, including repeats) is checked.
 */
const REDIRECT_FIELDS = ['callbackURL', 'errorCallbackURL', 'newUserCallbackURL', 'redirectTo'] as const

/**
 * Endpoints that read a client-supplied redirect parameter and send the
 * browser there once the flow completes (paths as better-auth reports them,
 * /api/auth stripped). Defence in depth on top of better-auth's own origin
 * checks (hitly#353 / hitly#367 §2).
 */
const CALLBACK_URL_ENTRY_POINTS: { method: 'GET' | 'POST'; path: RegExp }[] = [
  { method: 'POST', path: /^\/sign-in\/social$/ },
  { method: 'GET', path: /^\/callback\/[^/]+$/ },
  { method: 'POST', path: /^\/callback\/[^/]+$/ },
  { method: 'GET', path: /^\/magic-link\/verify$/ },
  { method: 'POST', path: /^\/sign-in\/email-otp$/ },
  { method: 'POST', path: /^\/email-otp\/verify-email$/ },
  { method: 'GET', path: /^\/oauth2\/callback\/[^/]+$/ },
  { method: 'GET', path: /^\/verify-email$/ },
  { method: 'GET', path: /^\/reset-password\/[^/]+$/ },
  { method: 'POST', path: /^\/request-password-reset$/ },
  { method: 'POST', path: /^\/sign-up\/email$/ },
  { method: 'POST', path: /^\/sign-in\/email$/ },
  { method: 'POST', path: /^\/send-verification-email$/ },
  { method: 'POST', path: /^\/change-email$/ },
  { method: 'POST', path: /^\/link-social$/ },
]

function isCallbackEntryPoint(method: string, path: string): boolean {
  return CALLBACK_URL_ENTRY_POINTS.some((e) => e.method === method && e.path.test(path))
}

/** Same-site path or the inbox fallback; non-strings count as unsafe. */
function sanitiseRedirectValue(value: unknown): string {
  return safeReturnPath(value) ?? SAFE_REDIRECT_FALLBACK
}

function rewriteRedirectSearchParams(url: URL): boolean {
  let changed = false
  for (const field of REDIRECT_FIELDS) {
    const values = url.searchParams.getAll(field)
    if (values.length === 0) continue
    const next = values.map((value) => {
      const safe = sanitiseRedirectValue(value)
      if (safe !== value) changed = true
      return safe
    })
    url.searchParams.delete(field)
    for (const value of next) url.searchParams.append(field, value)
  }
  return changed
}

function rewriteRedirectObject(body: Record<string, unknown>): boolean {
  let changed = false
  for (const field of REDIRECT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) continue
    const safe = sanitiseRedirectValue(body[field])
    if (body[field] !== safe) {
      body[field] = safe
      changed = true
    }
  }
  return changed
}

function rewriteRedirectFormBody(raw: string): { body: string; changed: boolean } {
  const params = new URLSearchParams(raw)
  let changed = false
  for (const field of REDIRECT_FIELDS) {
    const values = params.getAll(field)
    if (values.length === 0) continue
    const next = values.map((value) => {
      const safe = sanitiseRedirectValue(value)
      if (safe !== value) changed = true
      return safe
    })
    params.delete(field)
    for (const value of next) params.append(field, value)
  }
  return { body: params.toString(), changed }
}

/**
 * Classify Content-Type the way better-call 1.4.0 does (dist/utils.mjs):
 * lowercase + trim the full header; JSON via
 * `/^application\/([a-z0-9.+-]*\+)?json/i` (no `$` end anchor); form via
 * `includes('application/x-www-form-urlencoded')`. Matching that allow-list
 * exactly means a body better-call would parse cannot skip the rewrite
 * (hitly#367 review MUST-1 / MUST-1b).
 */
function requestBodyKind(contentType: string): 'json' | 'form' | 'other' {
  const lower = contentType.toLowerCase().trim()
  if (/^application\/([a-z0-9.+-]*\+)?json/i.test(lower)) return 'json'
  if (lower.includes('application/x-www-form-urlencoded')) return 'form'
  return 'other'
}

/**
 * Rewrites every unsafe redirect field on a guarded entry point to `/inbox`
 * and returns a request the real handler can still read (hitly#367 §§1–5).
 * Safe values, method, path, headers and content-type are preserved.
 */
async function withSafeRedirectParams(request: Request): Promise<Request> {
  const url = new URL(request.url)
  const path = url.pathname.replace(/^\/api\/auth/, '')
  if (!isCallbackEntryPoint(request.method, path)) return request

  const queryChanged = rewriteRedirectSearchParams(url)

  if (request.method !== 'POST') {
    if (!queryChanged) return request
    return new Request(url, { method: request.method, headers: request.headers })
  }

  const contentType = request.headers.get('content-type') ?? ''
  const kind = requestBodyKind(contentType)
  const rawBody = await request.text()

  let nextBody = rawBody
  let bodyChanged = false

  if (rawBody.length > 0 && kind === 'json') {
    try {
      const parsed: unknown = JSON.parse(rawBody)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const object = parsed as Record<string, unknown>
        bodyChanged = rewriteRedirectObject(object)
        if (bodyChanged) nextBody = JSON.stringify(object)
      }
    } catch {
      // Unparseable JSON is left for better-auth; nothing to rewrite.
    }
  } else if (rawBody.length > 0 && kind === 'form') {
    const rewritten = rewriteRedirectFormBody(rawBody)
    nextBody = rewritten.body
    bodyChanged = rewritten.changed
  }

  if (!queryChanged && !bodyChanged) {
    // Re-attach the consumed body so the handler can still read it.
    return new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: rawBody.length > 0 ? rawBody : undefined,
    })
  }

  return new Request(url, {
    method: request.method,
    headers: request.headers,
    body: nextBody.length > 0 ? nextBody : undefined,
  })
}

/**
 * Shared entry for both verbs. The auth surface must never answer with 500
 * for a path it does not recognise: better-auth replies to unmatched paths
 * with a bare 404, and this wrapper turns that (or any non-Response result)
 * into a JSON 404, so an unknown auth path is a clean 404 rather than an
 * HTML error page.
 */
// Exported for tests: normalises the auth handler's replies so unknown paths
// resolve to a JSON 404.
export async function handleAuthRequest(
  request: Request,
  run: (request: Request) => Promise<Response>,
): Promise<Response> {
  // Register / list / rename / delete go through /api/session/passkey so
  // they can require the current password. The plugin's own management
  // paths would skip that check.
  if (isPasskeyPluginManagementPath(request.url)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  // Better Auth's own delete-user endpoint would drop the users row with
  // none of the account-deletion rules applied (no re-auth, no typed
  // confirmation, no workspace rulings, no anonymisation, no notice), so it
  // is not reachable: /api/session/delete-account is the only way in.
  if (isRawAccountDeletePath(request.url)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  // Replace off-site redirect fields with /inbox before better-auth runs
  // (hitly#367 §1). Every provider entry point sits behind the same rule.
  const safeRequest = await withSafeRedirectParams(request)
  // The stock plugin hardcodes userVerification: preferred and
  // requireUserVerification: false. Reject UV-less assertions before the
  // plugin can mint a session, and rewrite authenticate options to required.
  //
  // LOAD-BEARING: the stock better-auth passkey plugin hardcodes
  // requireUserVerification false for authentication, so removing this
  // pre-check would let UV-less assertions through. Covered by the
  // positive UV tests in lib/passkey.test.ts and lib/passkey.live.test.ts
  // (an assertion with authenticatorData flags bit 0x04 at offset 32 must
  // reach the stock handler; assertionHasUserVerification always returning
  // false would fail those tests).
  if (
    isPasskeyPluginAuthenticatePath(safeRequest.url, '/passkey/verify-authentication') &&
    safeRequest.method === 'POST'
  ) {
    const body = await safeRequest.clone().json().catch(() => null)
    if (!assertionHasUserVerification(body)) {
      return NextResponse.json({ error: 'verification_failed', code: 'USER_VERIFICATION_REQUIRED' }, { status: 400 })
    }
  }
  const response = await run(withNativeAuthOrigin(safeRequest))
  if (response instanceof Response) {
    if (response.status === 404) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    // The shared-database endpoint limiter (lib/rate-limit.ts) answers 429
    // through Better Auth, which names the wait in X-Retry-After; answer the
    // standard Retry-After header too so any client can honour it.
    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after') ?? response.headers.get('x-retry-after')
      if (retryAfter && !response.headers.get('retry-after')) response.headers.set('retry-after', retryAfter)
    }
    if (
      isPasskeyPluginAuthenticatePath(safeRequest.url, '/passkey/generate-authenticate-options') &&
      response.ok
    ) {
      return rewriteAuthenticateOptions(response)
    }
    return response
  }
  return NextResponse.json({ error: 'Not found' }, { status: 404 })
}

async function rewriteAuthenticateOptions(response: Response): Promise<Response> {
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!data || typeof data !== 'object') return response
  const next = NextResponse.json(withRequiredUserVerification(data), { status: response.status })
  for (const cookie of response.headers.getSetCookie()) next.headers.append('set-cookie', cookie)
  const cache = response.headers.get('cache-control')
  if (cache) next.headers.set('cache-control', cache)
  next.headers.set('referrer-policy', 'no-referrer')
  return next
}

export async function GET(request: Request) {
  const next = handlers()
  if (!next) return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  const response = await handleAuthRequest(request, next.GET)
  // Suspension first: a suspended user must never receive an MFA challenge.
  return holdPasswordSignInIfMfa(request, await gateSuspendedSignIn(request, response))
}

export async function POST(request: Request) {
  const next = handlers()
  if (!next) return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  const response = await handleAuthRequest(request, next.POST)
  return holdPasswordSignInIfMfa(request, await gateSuspendedSignIn(request, response))
}
