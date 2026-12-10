/**
 * The sign-in gate for suspended accounts (issue #336).
 *
 * Suspended users must not be able to sign in by ANY method — email/password,
 * social, passkey — and must see one neutral message. The gate runs in the
 * auth catch-all after the Better Auth handler has minted a session and
 * BEFORE the MFA hold (lib/mfa-sign-in.ts), so a suspended user never even
 * receives an MFA challenge.
 *
 * Placement mirrors the MFA hold's response-side interception: on the routes
 * that mint a session (every SESSION_ROUTE_POLICY action except
 * `not-sign-in` — that set is exactly the MFA hold's `hold` set plus the
 * passkey `uv-satisfies-mfa` path), if the response carries a fresh session
 * cookie for a suspended user, the new session row is deleted, the cookie is
 * dropped, and the client gets the neutral refusal instead.
 *
 * Fail closed: a session we cannot attribute to a user, or a suspension
 * status we cannot read, revokes the new session and answers 500. A sign-in
 * that cannot be checked is a sign-in that did not happen.
 *
 * Suspending also deletes existing session rows (lib/user-suspension.ts), so
 * there is deliberately no gate on the session-refresh routes: /get-session
 * has nothing to refresh for a suspended account.
 */

import { NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { sessions, users } from '@hitly/db/schema'
import { auth } from './auth'
import { db } from './db'
import { hasFreshSessionCookie, sessionRoutePolicyFor } from './mfa-sign-in'

/** The one neutral message a suspended user may be shown. */
export const SUSPENDED_SIGN_IN_MESSAGE = 'This account is suspended. Contact support.'
export const SUSPENDED_LOGIN_PARAM = 'suspended'

const SUSPENDED_LOG = '[hitly user-ops] sign_in_blocked_suspended'

export interface SuspensionGateDeps {
  database?: NonNullable<typeof db>
  log?: (line: string) => void
  /** Resolves the user behind a just-minted session cookie. Override for tests. */
  sessionUserOf?: (setCookies: string[]) => Promise<string | null>
}

/** True when this request targets a route that mints a session. */
export function isSessionMintRoute(request: Request): boolean {
  const policy = sessionRoutePolicyFor(request)
  return policy !== null && policy.action !== 'not-sign-in'
}

function readSetCookies(response: Response): string[] {
  return typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
}

async function jsonUserId(response: Response): Promise<string | null> {
  try {
    const data = (await response.clone().json()) as { user?: { id?: string } } | null
    return typeof data?.user?.id === 'string' ? data.user.id : null
  } catch {
    return null
  }
}

async function defaultSessionUserOf(setCookies: string[]): Promise<string | null> {
  if (!auth) return null
  const cookie = setCookies.map((entry) => entry.split(';')[0]).join('; ')
  if (!cookie) return null
  try {
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) })
    return session?.user?.id ?? null
  } catch {
    return null
  }
}

function refused(response: Response, loginUrl: string): NextResponse {
  // Social callbacks present by redirecting; keep that shape so the browser
  // lands on the login page instead of on a JSON body.
  if (response.status >= 300) {
    const held = NextResponse.redirect(loginUrl, 302)
    held.headers.set('cache-control', 'no-store')
    held.headers.set('referrer-policy', 'no-referrer')
    return held
  }
  // `message` top-level matches what AuthForm renders for Better Auth sign-in
  // failures; `error.message` mirrors the Better Auth error object shape.
  const held = NextResponse.json(
    { message: SUSPENDED_SIGN_IN_MESSAGE, error: { message: SUSPENDED_SIGN_IN_MESSAGE } },
    { status: 403 },
  )
  held.headers.set('cache-control', 'no-store')
  held.headers.set('referrer-policy', 'no-referrer')
  return held
}

function failed(): NextResponse {
  const held = NextResponse.json({ error: 'sign_in_failed' }, { status: 500 })
  held.headers.set('cache-control', 'no-store')
  held.headers.set('referrer-policy', 'no-referrer')
  return held
}

/**
 * Inspect a just-completed auth response. If it minted a session for a
 * suspended user, the session is deleted and the neutral refusal replaces the
 * response. Everything else passes through untouched.
 */
export async function gateSuspendedSignIn(
  request: Request,
  response: Response,
  deps: SuspensionGateDeps = {},
): Promise<Response> {
  if (!isSessionMintRoute(request)) return response
  const setCookies = readSetCookies(response)
  if (!hasFreshSessionCookie(setCookies)) return response

  const log = deps.log ?? ((line: string) => console.warn(line))
  const database = deps.database ?? db
  if (!database) {
    // No database means the mint could not have happened; treat as anomalous.
    return failed()
  }

  let userId = await jsonUserId(response)
  if (!userId) userId = await (deps.sessionUserOf ?? defaultSessionUserOf)(setCookies)
  if (!userId) {
    log(`${SUSPENDED_LOG} unattributable_session`)
    return failed()
  }

  let suspendedAt: Date | null
  try {
    const rows = await database
      .select({ suspendedAt: users.suspendedAt })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
    if (!rows[0]) {
      // A session was minted for a user row that does not exist.
      log(`${SUSPENDED_LOG} missing_user`)
      return failed()
    }
    suspendedAt = rows[0].suspendedAt
  } catch (error) {
    log(`[hitly user-ops] Could not read suspension status: ${error instanceof Error ? error.name : 'error'}`)
    return failed()
  }
  if (!suspendedAt) return response

  // The suspension stands: kill the session this response just minted. The
  // set-cookie headers are dropped because the refusal is a new response.
  try {
    await database.delete(sessions).where(eq(sessions.userId, userId))
  } catch (error) {
    // The row survives; the cookie is still dropped, but say so loudly and
    // fail closed rather than mint past a suspension we could not enforce.
    log(`[hitly user-ops] Could not revoke suspended session: ${error instanceof Error ? error.name : 'error'}`)
    return failed()
  }
  log(`${SUSPENDED_LOG} user=${userId} route=${request.method}`)
  const base = process.env.BETTER_AUTH_URL ?? 'http://localhost:3001'
  return refused(response, `${base}/login?${SUSPENDED_LOGIN_PARAM}=1`)
}
