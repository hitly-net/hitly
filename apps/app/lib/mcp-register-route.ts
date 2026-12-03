import type { RestLimitAcquire } from './rest-limit'
import { applyRestLimit, clientAddressRestSubject, hashRestSubject } from './rest-limit'

/**
 * POST /api/v1/oauth/register — RFC 7591 dynamic client registration for
 * MCP clients (Grok etc.). The registration logic itself lives behind the
 * edition seam (`@hitly/cloud/mcp-oauth/routes`); this wrapper owns the one
 * thing that must run regardless of edition: the abuse budget.
 *
 * Contract:
 *  - the budget keys on the client ADDRESS only. Every registration field
 *    (client_name, redirect_uris, …) is self-declared and freely rotatable,
 *    so nothing in the body may key a bucket;
 *  - the address goes in hashed, never raw (same convention as failed-auth);
 *  - over budget is exactly 429 + Retry-After before the delegate runs, so a
 *    flooded registry never reaches the database.
 */

export interface McpRegisterDeps {
  /** The real registrar, delegated with the original request. */
  delegate: (request: Request) => Promise<Response>
  acquire?: RestLimitAcquire
  log?: (event: Record<string, unknown>) => void
}

export function handleMcpRegisterFactory(deps: McpRegisterDeps) {
  return async function handleRegisterPost(request: Request): Promise<Response> {
    const subject = hashRestSubject(`oauth-register\0${clientAddressRestSubject(request.headers)}`)
    const limited = await applyRestLimit('oauth-register', subject, deps.acquire)
    if (limited) {
      deps.log?.({ route: 'oauth.register', outcome: 'rate_limited' })
      return limited
    }
    const response = await deps.delegate(request)
    deps.log?.({ route: 'oauth.register', outcome: response.ok ? 'accepted' : 'rejected', status: response.status })
    return response
  }
}
