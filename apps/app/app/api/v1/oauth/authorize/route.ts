import { cookies } from 'next/headers'
import { handleAuthorize, submitConsent, type AuthorizeContext } from '@hitly/cloud/mcp-oauth/routes'
import { requireApiSession } from '@/lib/api-session'
import { buildAuthorizeContext, createHttpProjectForConsent } from '@/lib/mcp-authorize-context'
import { WORKSPACE_COOKIE } from '@/lib/context'

/**
 * MCP OAuth authorization endpoint. The browser arrives here from the
 * marketplace agent (Grok etc.); a signed-in operator sees the consent screen
 * listing the HTTP projects they administer, with an inline create option
 * when they can add an HTTP project in the current workspace (hitly#374).
 * An unauthenticated visitor is sent to /login with the full authorize URL
 * preserved in `next`.
 *
 * The token and verify endpoints are machine-facing and stay sessionless, so
 * only this endpoint consumes the session-authed budget.
 */
async function contextOrNull(): Promise<AuthorizeContext | null> {
  const authResult = await requireApiSession()
  if (!authResult.ok) return null
  const requested = (await cookies()).get(WORKSPACE_COOKIE)?.value
  return buildAuthorizeContext(authResult.session.user.id, requested)
}

const createHooks = { createHttpProject: createHttpProjectForConsent() }

export async function GET(request: Request) {
  return handleAuthorize(request, await contextOrNull(), createHooks)
}

export async function POST(request: Request) {
  return submitConsent(request, await contextOrNull(), createHooks)
}
