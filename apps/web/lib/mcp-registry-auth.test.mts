import { test } from 'node:test'
import assert from 'node:assert/strict'

await import('./test/preload.mjs')

const { buildMcpRegistryAuth, MCP_REGISTRY_AUTH_LINE } = await import('@/lib/mcp-registry-auth.ts')
const { GET } = await import('@/app/.well-known/mcp-registry-auth/route.ts')

test('body is exactly the registry verification line (plus trailing newline)', () => {
  assert.equal(
    MCP_REGISTRY_AUTH_LINE,
    'v=MCPv1; k=ed25519; p=6fApjVgCS8Gn3TxSNNxVwuXvig6SiKoiZ0jwlWYgl34=',
  )
  assert.match(buildMcpRegistryAuth(), /^v=MCPv1; k=ed25519; p=[A-Za-z0-9+/=]+\n$/)
})

test('route GET serves 200 text/plain with no redirect and no cookies', async () => {
  const response = GET()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(response.headers.get('location'), null)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(await response.text(), buildMcpRegistryAuth())
})
