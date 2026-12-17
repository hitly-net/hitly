/**
 * MCP Registry domain verification, served publicly at
 * /.well-known/mcp-registry-auth on the marketing site (hitly.net).
 *
 * The registry checks that this exact line is returned as plain text, with
 * status 200 and no redirect, to prove control of the hitly.net domain before
 * publishing the server as net.hitly/mcp. The value is the PUBLIC half of an
 * Ed25519 key pair and is safe to commit; the private key is never stored in
 * this repository.
 *
 * A route handler (rather than a file in public/) because an extensionless
 * static file would be served as application/octet-stream, not text/plain.
 */

export const MCP_REGISTRY_AUTH_LINE =
  'v=MCPv1; k=ed25519; p=6fApjVgCS8Gn3TxSNNxVwuXvig6SiKoiZ0jwlWYgl34='

export function buildMcpRegistryAuth(): string {
  return MCP_REGISTRY_AUTH_LINE + '\n'
}

export function mcpRegistryAuthResponse(): Response {
  return new Response(buildMcpRegistryAuth(), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  })
}
