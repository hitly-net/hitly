import { auth } from '@/lib/auth'
import { withNativeAuthOrigin } from '@/lib/cors'
import { isRawAccountDeletePath } from '@/lib/account-deletion'
import { holdPasswordSignInIfMfa } from '@/lib/mfa-sign-in'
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

/**
 * Endpoints that read a client-supplied redirect destination and redirect to
 * it once sign-in (or an email action) completes (paths as better-auth
 * reports them, /api/auth stripped). GET carries the values in the query
 * string, POST in the JSON or form-urlencoded body.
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

/**
 * Every redirect field better-auth accepts on these endpoints (hitly#367
 * §2–3). The same uniform set is policed on every guarded endpoint — one
 * rule in one place: `redirectTo` is only meaningful on
 * /request-password-reset, the callbackURL trio appears across social
 * sign-in, callbacks and link-social, and policing fields an endpoint
 * ignores costs nothing while missing one is an open redirect.
 */
const RETURN_URL_FIELDS: string[] = ['callbackURL', 'errorCallbackURL', 'newUserCallbackURL', 'redirectTo']

/** Where an unsafe redirect value is rewritten to (issue #367 §1). */
const FALLBACK_RETURN_URL = '/inbox'

/**
 * Rewrite every unsafe redirect value on a guarded endpoint to the inbox
 * fallback before better-auth runs (hitly#367 §1–5). The client always
 * sends values already validated by safeReturnPath, so anything else here
 * is hand-crafted; the sign-in is not failed, only the destination is
 * replaced. Every occurrence counts: each value of repeated query keys, and
 * in POST bodies for both JSON and x-www-form-urlencoded, with non-string
 * JSON values (arrays, objects, numbers, null) treated as unsafe. Method,
 * path, headers, content type and body re-readability are preserved. The
 * original Request is returned untouched when nothing needed rewriting, so
 * safe values pass byte-identical.
 */
async function sanitizeReturnUrls(request: Request): Promise<Request> {
  const url = new URL(request.url)
  const path = url.pathname.replace(/^\/api\/auth/, '')
  if (!CALLBACK_URL_ENTRY_POINTS.some((e) => e.method === request.method && e.path.test(path))) {
    return request
  }

  let changed = false

  // Query string: check every value of repeated keys; rebuild only when at
  // least one value is unsafe, so a safe query keeps its exact encoding.
  let rebuiltQuery: URLSearchParams | null = null
  {
    const entries: [string, string][] = []
    for (const [key, value] of url.searchParams) {
      if (RETURN_URL_FIELDS.includes(key) && safeReturnPath(value) === undefined) {
        entries.push([key, FALLBACK_RETURN_URL])
        changed = true
      } else {
        entries.push([key, value])
      }
    }
    if (changed) rebuiltQuery = new URLSearchParams(entries)
  }

  // Body: read through a clone so the original stays readable for
  // better-auth even when nothing is rewritten. better-auth parses JSON and
  // form-urlencoded bodies; anything else it does not read as fields, so
  // only those two content types are policed.
  let bodyText: string | null = null
  if (request.method === 'POST') {
    const contentType = request.headers.get('content-type') ?? ''
    if (contentType.includes('application/x-www-form-urlencoded')) {
      bodyText = await request.clone().text()
      const form = new URLSearchParams(bodyText)
      const entries: [string, string][] = []
      let formChanged = false
      for (const [key, value] of form) {
        if (RETURN_URL_FIELDS.includes(key) && safeReturnPath(value) === undefined) {
          entries.push([key, FALLBACK_RETURN_URL])
          formChanged = true
        } else {
          entries.push([key, value])
        }
      }
      if (formChanged) {
        bodyText = new URLSearchParams(entries).toString()
        changed = true
      }
    } else if (contentType.includes('application/json')) {
      bodyText = await request.clone().text()
      let parsed: unknown
      try {
        parsed = JSON.parse(bodyText)
      } catch {
        parsed = null // not JSON: leave the body for better-auth to judge
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>
        let bodyChanged = false
        for (const field of RETURN_URL_FIELDS) {
          // Presence is checked with `in` so a null or array value counts
          // as an unsafe occurrence, not as an absent field.
          if (field in record && safeReturnPath(record[field]) === undefined) {
            record[field] = FALLBACK_RETURN_URL
            bodyChanged = true
          }
        }
        if (bodyChanged) {
          bodyText = JSON.stringify(record)
          changed = true
        }
      }
    }
  }

  if (!changed) return request

  if (rebuiltQuery) url.search = rebuiltQuery.toString()
  const headers = new Headers(request.headers)
  // The rewritten body (or query) changes the length; let the platform
  // recompute it.
  headers.delete('content-length')
  const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers }
  if (bodyText !== null) init.body = bodyText
  else if (request.body) {
    init.body = request.body
    init.duplex = 'half'
  }
  return new Request(url.toString(), init)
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
  // A sign-in endpoint must never be handed an off-site destination: unsafe
  // redirect values are rewritten to the inbox fallback rather than failing
  // the request (hitly#367 §1).
  request = await sanitizeReturnUrls(request)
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
  if (isPasskeyPluginAuthenticatePath(request.url, '/passkey/verify-authentication') && request.method === 'POST') {
    const body = await request.clone().json().catch(() => null)
    if (!assertionHasUserVerification(body)) {
      return NextResponse.json({ error: 'verification_failed', code: 'USER_VERIFICATION_REQUIRED' }, { status: 400 })
    }
  }
  const response = await run(withNativeAuthOrigin(request))
  if (response instanceof Response) {
    if (response.status === 404) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    // The shared-database endpoint limiter (lib/rate-limit.ts) answers 429
    // through Better Auth, which names the wait in X-Retry-After; answer the
    // standard Retry-After header too so any client can honour it.
    if (response.status === 429) {
      const retryAfter = response.headers.get('retry-after') ?? response.headers.get('x-retry-after')
      if (retryAfter && !response.headers.get('retry-after')) response.headers.set('retry-after', retryAfter)
    }
    if (isPasskeyPluginAuthenticatePath(request.url, '/passkey/generate-authenticate-options') && response.ok) {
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
  return holdPasswordSignInIfMfa(request, response)
}

export async function POST(request: Request) {
  const next = handlers()
  if (!next) return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  const response = await handleAuthRequest(request, next.POST)
  return holdPasswordSignInIfMfa(request, response)
}
