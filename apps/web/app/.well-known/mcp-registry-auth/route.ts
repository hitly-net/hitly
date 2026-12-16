import { mcpRegistryAuthResponse } from '@/lib/mcp-registry-auth'

/**
 * MCP Registry domain verification. Public: no auth, no cookies, no
 * workspace context. Serves the public key line as text/plain from
 * lib/mcp-registry-auth.ts.
 */
export const revalidate = false

export function GET() {
  return mcpRegistryAuthResponse()
}
