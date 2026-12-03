import { handleRegisterEndpoint } from '@hitly/cloud/mcp-oauth/routes'
import { handleMcpRegisterFactory } from '@/lib/mcp-register-route'

/**
 * RFC 7591 Dynamic Client Registration for MCP clients: a connecting agent
 * (Grok etc.) posts its metadata here and receives a public client_id — no
 * secret is ever issued, PKCE S256 is enforced downstream. The registrar
 * lives behind the edition seam; the per-address abuse budget runs first
 * (see lib/mcp-register-route.ts). Self-registered clients are marked
 * unverified on the consent screen.
 */
const handlePost = handleMcpRegisterFactory({
  delegate: (request) => handleRegisterEndpoint(request),
})

export async function POST(request: Request) {
  return handlePost(request)
}
