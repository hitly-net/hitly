import assert from 'node:assert/strict'
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http'
import { test } from 'node:test'
import { hostHeaderAllowed, isLoopbackBind, normaliseOrigin, originAllowed, originDecision } from './security.ts'
import { DEFAULT_ALLOWED_ORIGINS, loadConfig } from './config.ts'
import { startHarness, TEST_KEY } from './test-helpers.ts'

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '0' } },
})

/** Raw HTTP POST to /mcp with exact headers (no implicit Origin, like server-to-server clients). */
function rawPost(
  port: number,
  headers: Record<string, string>,
  body: string = INITIALIZE,
): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

const auth = { authorization: `Bearer ${TEST_KEY}` }

/** Raw HTTP OPTIONS to /mcp with exact headers (what a browser sends for a cross-origin POST). */
function rawOptions(
  port: number,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: '/mcp', method: 'OPTIONS', headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

test('a foreign Origin is refused with 403 before auth and never reaches the host', async () => {
  const h = await startHarness()
  try {
    const res = await rawPost(address(h.url).port, { ...auth, origin: 'https://evil.example' })
    assert.equal(res.status, 403)
    assert.match(res.text, /Origin not allowed/)
    // Refused even with a valid key, and before the credential is considered.
    const noKey = await rawPost(address(h.url).port, { origin: 'https://evil.example' })
    assert.equal(noKey.status, 403)
    assert.equal(h.host.ingests.length, 0)
    assert.ok(h.logs.some((line) => JSON.parse(line).status === 'origin_denied'))
  } finally {
    await h.close()
  }
})

test('no Origin (server-to-server) passes; loopback Origin passes while loopback-bound', async () => {
  const h = await startHarness()
  try {
    const noOrigin = await rawPost(address(h.url).port, { ...auth })
    assert.equal(noOrigin.status, 200)
    assert.match(noOrigin.text, /"name":"hitly"/)
    const loopback = await rawPost(address(h.url).port, { ...auth, origin: 'http://127.0.0.1:9999' })
    assert.equal(loopback.status, 200)
    const localhost = await rawPost(address(h.url).port, { ...auth, origin: 'http://localhost:4321' })
    assert.equal(localhost.status, 200)
  } finally {
    await h.close()
  }
})

test('HITLY_MCP_ALLOWED_ORIGINS extends the allowlist and still refuses foreign origins', async () => {
  const h = await startHarness({ env: { HITLY_MCP_ALLOWED_ORIGINS: 'https://bot.example, http://localhost:8080' } })
  try {
    assert.deepEqual(h.config.allowedOrigins, [...DEFAULT_ALLOWED_ORIGINS, 'https://bot.example', 'http://localhost:8080'])
    assert.equal((await rawPost(address(h.url).port, { ...auth, origin: 'https://bot.example' })).status, 200)
    assert.equal((await rawPost(address(h.url).port, { ...auth, origin: 'https://evil.example' })).status, 403)
  } finally {
    await h.close()
  }
})

test('the default connector origins pass the Origin gate; suffix traps do not', async () => {
  const h = await startHarness()
  try {
    const port = address(h.url).port
    for (const origin of ['https://chatgpt.com', 'https://claude.ai', 'https://claude.com', 'https://grok.com']) {
      const res = await rawPost(port, { ...auth, origin })
      assert.equal(res.status, 200, `POST from ${origin}`)
      assert.match(res.text, /"name":"hitly"/)
    }
    // Suffix traps must not sneak past the exact-match allowlist.
    assert.equal((await rawPost(port, { ...auth, origin: 'https://chatgpt.com.evil.example' })).status, 403)
    assert.equal((await rawPost(port, { ...auth, origin: 'https://evil.example/chatgpt.com' })).status, 403)
    assert.ok(h.logs.some((line) => JSON.parse(line).status === 'origin_denied'))
  } finally {
    await h.close()
  }
})

/**
 * Lookalikes the exact-match gate must refuse: suffix, subdomain, wrong-scheme
 * and wrong-port variants of the default connector origins. Each one must get
 * the plain foreign-origin 403 — before auth, with no access-control-* header
 * to read. These pin the gate against any implementation that matched loosely
 * (endsWith/includes/case- or port-insensitively): under such a gate they
 * would pass, and these tests must go red.
 */
const LOOKALIKE_ORIGINS = [
  'https://evilchatgpt.com',
  'https://notclaude.ai',
  'https://www.chatgpt.com',
  'https://evil.claude.ai',
  'https://x.grok.com',
  'https://x.claude.com',
  'http://chatgpt.com',
  'http://claude.ai',
  'https://chatgpt.com:8443',
  'http://chatgpt.com:3000',
]

function assertNoCorsHeaders(headers: IncomingHttpHeaders): void {
  const leaked = Object.keys(headers).filter((name) => name.startsWith('access-control-'))
  assert.deepEqual(leaked, [], 'response carries no access-control-* headers')
}

for (const origin of LOOKALIKE_ORIGINS) {
  test(`POST from ${origin} is refused 403 with no CORS headers (exact-match allowlist)`, async () => {
    const h = await startHarness()
    try {
      // Even with a valid key: the Origin gate runs first and only ever matches exactly.
      const res = await rawPost(address(h.url).port, { ...auth, origin })
      assert.equal(res.status, 403, `POST from ${origin}`)
      assert.match(res.text, /Origin not allowed/)
      assertNoCorsHeaders(res.headers)
      assert.equal(h.host.ingests.length, 0)
    } finally {
      await h.close()
    }
  })
  test(`OPTIONS from ${origin} is refused 403 with no CORS headers (exact-match allowlist)`, async () => {
    const h = await startHarness()
    try {
      const res = await rawOptions(address(h.url).port, { origin, 'access-control-request-method': 'POST' })
      assert.equal(res.status, 403, `OPTIONS from ${origin}`)
      assertNoCorsHeaders(res.headers)
    } finally {
      await h.close()
    }
  })
}

test('the server public origin (HITLY_MCP_PUBLIC_URL) is always allowed on /mcp', async () => {
  const h = await startHarness({ env: { HITLY_MCP_PUBLIC_URL: 'https://mcp.hitly.example' } })
  try {
    assert.equal(h.config.publicUrlOrigin, 'https://mcp.hitly.example')
    assert.equal((await rawPost(address(h.url).port, { ...auth, origin: 'https://mcp.hitly.example' })).status, 200)
  } finally {
    await h.close()
  }
})

test('Host header must be loopback while bound to loopback (DNS-rebinding defence)', async () => {
  const h = await startHarness()
  try {
    const port = address(h.url).port
    assert.equal((await rawPost(port, { ...auth, host: 'evil.example:3006' })).status, 403)
    assert.equal((await rawPost(port, { ...auth, host: '127.0.0.1' })).status, 200)
    assert.equal((await rawPost(port, { ...auth, host: `localhost:${String(port)}` })).status, 200)
    assert.equal((await rawPost(port, { ...auth, host: '[::1]:3006' })).status, 200)
    assert.ok(h.logs.some((line) => JSON.parse(line).status === 'host_denied'))
  } finally {
    await h.close()
  }
})

test('Host check is off when bound to a public interface; Origin check is not', async () => {
  const h = await startHarness({ env: { HITLY_MCP_HOST: '0.0.0.0' } })
  try {
    const port = address(h.url).port
    assert.equal((await rawPost(port, { ...auth, host: 'mcp.hitly.example' })).status, 200)
    assert.equal((await rawPost(port, { ...auth, origin: 'https://evil.example', host: 'mcp.hitly.example' })).status, 403)
  } finally {
    await h.close()
  }
})

test('OPTIONS /mcp preflights for a default connector origin with the exact CORS contract', async () => {
  const h = await startHarness()
  try {
    const res = await rawOptions(address(h.url).port, {
      origin: 'https://chatgpt.com',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization,content-type,mcp-protocol-version,mcp-session-id',
    })
    assert.equal(res.status, 204)
    assert.equal(res.text, '')
    assert.equal(res.headers['access-control-allow-origin'], 'https://chatgpt.com')
    assert.equal(res.headers['access-control-allow-methods'], 'POST, OPTIONS')
    assert.equal(res.headers['access-control-allow-headers'], 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id')
    assert.equal(res.headers['access-control-expose-headers'], 'WWW-Authenticate')
    assert.equal(res.headers['access-control-max-age'], '600')
    assert.equal(res.headers.vary, 'Origin')
    assert.equal(res.headers['cache-control'], 'no-store')
    // Never a credentialed CORS: the credential here is the Authorization header.
    assert.equal(res.headers['access-control-allow-credentials'], undefined)
  } finally {
    await h.close()
  }
})

test('OPTIONS /mcp echoes only the canonical origin: loopback and env-allowlisted origins pass', async () => {
  const h = await startHarness({ env: { HITLY_MCP_ALLOWED_ORIGINS: 'https://bot.example' } })
  try {
    const loopback = await rawOptions(address(h.url).port, { origin: 'http://127.0.0.1:9999' })
    assert.equal(loopback.status, 204)
    assert.equal(loopback.headers['access-control-allow-origin'], 'http://127.0.0.1:9999')
    assert.equal(loopback.headers['access-control-allow-credentials'], undefined)
    const bot = await rawOptions(address(h.url).port, { origin: 'https://Bot.Example' })
    assert.equal(bot.status, 204)
    // The canonical (lowercased) origin is echoed, never the raw header.
    assert.equal(bot.headers['access-control-allow-origin'], 'https://bot.example')
    assert.equal(bot.headers['access-control-allow-credentials'], undefined)
  } finally {
    await h.close()
  }
})

test('OPTIONS /mcp from a foreign origin gets 403 with no CORS headers and logs origin_denied', async () => {
  const h = await startHarness()
  try {
    const res = await rawOptions(address(h.url).port, { origin: 'https://evil.example', 'access-control-request-method': 'POST' })
    assert.equal(res.status, 403)
    assert.equal(res.headers['access-control-allow-origin'], undefined)
    assert.equal(res.headers['access-control-allow-methods'], undefined)
    assert.ok(h.logs.some((line) => JSON.parse(line).status === 'origin_denied'))
    // A suffix trap of a default origin is refused the same way.
    assert.equal((await rawOptions(address(h.url).port, { origin: 'https://chatgpt.com.evil.example' })).status, 403)
  } finally {
    await h.close()
  }
})

test('OPTIONS /mcp without an Origin is answered 204 without any allow-origin header', async () => {
  const h = await startHarness()
  try {
    const res = await rawOptions(address(h.url).port)
    assert.equal(res.status, 204)
    assert.equal(res.headers['access-control-allow-origin'], undefined)
    assert.equal(res.headers['access-control-allow-credentials'], undefined)
  } finally {
    await h.close()
  }
})

test('OPTIONS /mcp is a preflight, not a back door: non-loopback Host is refused while loopback-bound', async () => {
  const h = await startHarness()
  try {
    const res = await rawOptions(address(h.url).port, { origin: 'https://chatgpt.com', host: 'evil.example:3006' })
    assert.equal(res.status, 403)
    assert.equal(res.headers['access-control-allow-origin'], undefined)
    assert.ok(h.logs.some((line) => JSON.parse(line).status === 'host_denied'))
  } finally {
    await h.close()
  }
})

test('non-browser methods on /mcp still get 405 allow: POST (only GET-with-HTML and OPTIONS are special)', async () => {
  const h = await startHarness()
  try {
    const get = await new Promise<{ status: number; headers: IncomingHttpHeaders }>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: address(h.url).port, path: '/mcp', method: 'GET', headers: { accept: 'application/json' } }, (res) => {
        res.resume()
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }))
      })
      req.on('error', reject)
      req.end()
    })
    assert.equal(get.status, 405)
    assert.equal(get.headers.allow, 'POST')
    const del = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: address(h.url).port, path: '/mcp', method: 'DELETE', headers: { ...auth } }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      })
      req.on('error', reject)
      req.end()
    })
    assert.equal(del, 405)
  } finally {
    await h.close()
  }
})

/** The CORS contract a browser connector client needs on a POST response. */
function assertCorsEcho(res: { status: number; headers: IncomingHttpHeaders }, origin: string): void {
  // The canonical origin is echoed — never '*', never the raw header — so the
  // client can read the response; Vary keeps caches honest; the OAuth
  // challenge and the session id must be readable by the browser client.
  assert.equal(res.headers['access-control-allow-origin'], origin)
  assert.notEqual(res.headers['access-control-allow-origin'], '*')
  assert.equal(res.headers.vary, 'Origin')
  const exposed = String(res.headers['access-control-expose-headers']).toLowerCase()
  assert.ok(exposed.includes('www-authenticate'), 'exposes WWW-Authenticate')
  assert.ok(exposed.includes('mcp-session-id'), 'exposes Mcp-Session-Id')
  // Never a credentialed CORS: cookies are not the credential here.
  assert.equal(res.headers['access-control-allow-credentials'], undefined)
}

test('POST 200 from an allowed origin carries the CORS contract', async () => {
  const h = await startHarness()
  try {
    const res = await rawPost(address(h.url).port, { ...auth, origin: 'https://chatgpt.com' })
    assert.equal(res.status, 200)
    assert.match(res.text, /"name":"hitly"/)
    assertCorsEcho(res, 'https://chatgpt.com')
  } finally {
    await h.close()
  }
})

test('POST 401 OAuth challenge from an allowed origin carries the CORS contract', async () => {
  const h = await startHarness({ env: { HITLY_MCP_PUBLIC_URL: 'https://mcp.hitly.example' } })
  try {
    // No credentials: the browser client must still be able to read the
    // challenge and follow the OAuth flow.
    const res = await rawPost(address(h.url).port, { origin: 'https://claude.ai' })
    assert.equal(res.status, 401)
    assert.match(String(res.headers['www-authenticate']), /resource_metadata=/)
    assertCorsEcho(res, 'https://claude.ai')
  } finally {
    await h.close()
  }
})

test('POST echoes the canonical origin, never the raw header', async () => {
  const h = await startHarness({ env: { HITLY_MCP_ALLOWED_ORIGINS: 'https://bot.example' } })
  try {
    const res = await rawPost(address(h.url).port, { ...auth, origin: 'https://Bot.Example' })
    assert.equal(res.status, 200)
    assertCorsEcho(res, 'https://bot.example')
  } finally {
    await h.close()
  }
})

test('unauthenticated POST without an Origin still gets the 401 OAuth challenge', async () => {
  const h = await startHarness({ env: { HITLY_MCP_PUBLIC_URL: 'https://mcp.hitly.example' } })
  try {
    const res = await rawPost(address(h.url).port, {})
    assert.equal(res.status, 401)
    assert.match(
      String(res.headers['www-authenticate']),
      /resource_metadata="https:\/\/mcp\.hitly\.example\/\.well-known\/oauth-protected-resource"/,
    )
    // Server-to-server (no Origin): nothing to echo, no CORS headers at all.
    assert.equal(res.headers['access-control-allow-origin'], undefined)
    assert.equal(res.headers['access-control-allow-credentials'], undefined)
  } finally {
    await h.close()
  }
})

test('malformed and null Origins are refused; env entries must be origins', async () => {
  const h = await startHarness()
  try {
    assert.equal((await rawPost(address(h.url).port, { ...auth, origin: 'null' })).status, 403)
    assert.equal((await rawPost(address(h.url).port, { ...auth, origin: 'not a url' })).status, 403)
  } finally {
    await h.close()
  }
  assert.throws(() => loadConfig({ HITLY_MCP_ALLOWED_ORIGINS: 'https://ok.example/path' }), /HITLY_MCP_ALLOWED_ORIGINS/)
  assert.throws(() => loadConfig({ HITLY_MCP_ALLOWED_ORIGINS: 'ok.example' }), /HITLY_MCP_ALLOWED_ORIGINS/)
  assert.deepEqual(loadConfig({ HITLY_MCP_ALLOWED_ORIGINS: ' , ' }).allowedOrigins, [...DEFAULT_ALLOWED_ORIGINS])
})

test('security helpers unit behaviour', () => {
  assert.equal(isLoopbackBind('127.0.0.1'), true)
  assert.equal(isLoopbackBind('localhost'), true)
  assert.equal(isLoopbackBind('::1'), true)
  assert.equal(isLoopbackBind('0.0.0.0'), false)
  assert.equal(isLoopbackBind('::'), false)
  assert.equal(hostHeaderAllowed('127.0.0.1:3006'), true)
  assert.equal(hostHeaderAllowed('evil.example'), false)
  assert.equal(hostHeaderAllowed(undefined), false)
  assert.equal(normaliseOrigin('https://Bot.Example'), 'https://bot.example')
  assert.equal(normaliseOrigin('https://bot.example/path'), null)
  const policy = { allowedOrigins: new Set(['https://bot.example']), publicUrlOrigin: undefined, loopbackBound: true }
  assert.equal(originAllowed(undefined, policy), true)
  assert.equal(originAllowed('', policy), true)
  assert.equal(originAllowed('https://bot.example', policy), true)
  assert.equal(originAllowed('http://127.0.0.1:1', policy), true)
  assert.equal(originAllowed('http://127.0.0.1:1', { ...policy, loopbackBound: false }), false)
  assert.equal(originAllowed('https://evil.example', policy), false)
  assert.equal(originAllowed('null', policy), false)
  // originDecision mirrors originAllowed and carries the canonical echo value:
  // the normalised url.origin, never the raw header (the raw value is the
  // reflection vector CORS must not have).
  assert.deepEqual(originDecision(undefined, policy), { ok: true, echo: null })
  assert.deepEqual(originDecision('', policy), { ok: true, echo: null })
  assert.deepEqual(originDecision('https://bot.example', policy), { ok: true, echo: 'https://bot.example' })
  assert.deepEqual(originDecision('https://Bot.Example', policy), { ok: true, echo: 'https://bot.example' })
  assert.deepEqual(originDecision('http://127.0.0.1:1', policy), { ok: true, echo: 'http://127.0.0.1:1' })
  assert.deepEqual(originDecision('http://127.0.0.1:1', { ...policy, loopbackBound: false }), { ok: false })
  assert.deepEqual(originDecision('https://evil.example', policy), { ok: false })
  assert.deepEqual(originDecision('null', policy), { ok: false })
  assert.deepEqual(originDecision('not a url', policy), { ok: false })
  for (const probe of [undefined, '', 'https://bot.example', 'http://127.0.0.1:1', 'https://evil.example', 'null']) {
    assert.equal(originAllowed(probe, policy), originDecision(probe, policy).ok, `wrapper agrees for ${probe}`)
  }
})

function address(url: string): { port: number } {
  return { port: Number(new URL(url).port) }
}
