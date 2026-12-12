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

/**
 * Endpoints that read a client-supplied callbackURL and redirect to it once
 * sign-in completes (paths as better-auth reports them, /api/auth stripped).
 * GET carries the value in the query string, POST in the JSON body.
 */
const CALLBACK_URL_ENTRY_POINTS: { method: 'GET' | 'POST'; path: RegExp }[] = [
  { method: 'POST', path: /^\/sign-in\/social$/ },
  { method: 'GET', path: /^\/callback\/[^/]+$/ },
  { method: 'POST', path: /^\/callback\/[^/]+$/ },
  { method: 'GET', path: /^\/magic-link\/verify$/ },
  { method: 'POST', path: /^\/sign-in\/email-otp$/ },
  { method: 'POST', path: /^\/email-otp\/verify-email$/ },
  { method: 'GET', path: /^\/oauth2\/callback\/[^/]+$/ },
]

/**
 * True when a sign-in entry point carries a callbackURL that is not a
 * same-site path (hitly#353). The client always sends a value already
 * validated by safeReturnPath, so anything else here is hand-crafted:
 * an absolute or protocol-relative URL, an encoded traversal, or another
 * scheme. Rejecting it before better-auth runs keeps every provider —
 * mounted today or later — behind the same rule.
 */
async function hasUnsafeCallbackUrl(request: Request): Promise<boolean> {
  const url = new URL(request.url)
  const path = url.pathname.replace(/^\/api\/auth/, '')
  if (!CALLBACK_URL_ENTRY_POINTS.some((e) => e.method === request.method && e.path.test(path))) {
    return false
  }
  let value: unknown = url.searchParams.get('callbackURL')
  if (value === null && request.method === 'POST') {
    const body = (await request.clone().json().catch(() => null)) as Record<string, unknown> | null
    value = body && typeof body === 'object' ? body.callbackURL : null
  }
  if (value === null || value === undefined) return false
  return safeReturnPath(value) === undefined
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
  // A sign-in endpoint must never be handed an off-site destination.
  if (await hasUnsafeCallbackUrl(request)) {
    return NextResponse.json({ error: 'INVALID_CALLBACK_URL' }, { status: 400 })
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
  // Suspension first: a suspended user must never receive an MFA challenge.
  return holdPasswordSignInIfMfa(request, await gateSuspendedSignIn(request, response))
}

export async function POST(request: Request) {
  const next = handlers()
  if (!next) return NextResponse.json({ error: 'Database not configured' }, { status: 503 })
  const response = await handleAuthRequest(request, next.POST)
  return holdPasswordSignInIfMfa(request, await gateSuspendedSignIn(request, response))
}
