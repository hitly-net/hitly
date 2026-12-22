import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { MAX_BODY_BYTES, MCP_PATH, type McpConfig } from './config.ts'
import { HttpHostClient, type FetchLike, type HostClient } from './host-client.ts'
import { clientIdFor, createLogger, type Logger } from './logger.ts'
import { createRateLimiter, type McpRateAcquire } from './rate-limit.ts'
import { hostHeaderAllowed, isLoopbackBind, originDecision } from './security.ts'
import { registerTools } from './tools.ts'
import { extractBearer, protectedResourceMetadata, PROTECTED_RESOURCE_PATH, verifyDelegatedToken, type Bearer, type TokenVerification } from './oauth.ts'
import { MCP_PUBLIC_ORIGIN, SERVER_TITLE, WEBSITE_URL, brandAssetBytes, findBrandAsset, serverIcons } from './brand.ts'

export const SERVER_NAME = 'hitly'
export const SERVER_VERSION = '0.9.0'

export interface ServerDeps {
  logger?: Logger
  /** Override how a host client is built for a key (tests). */
  hostFor?: (apiKey: string) => HostClient
  fetchImpl?: FetchLike
  now?: () => number
  /** Clock for the rate limiter (tests); defaults to wall time. */
  rateNow?: () => number
  /**
   * Rate-limit decision for a client id (tests; or the DB-backed limiter
   * built in main.ts). Defaults to the per-process fixed-window limiter.
   */
  rateAcquire?: McpRateAcquire
  /**
   * Verify a delegated OAuth access token with the host (tests). Defaults to
   * `verifyDelegatedToken` against `config.apiUrl`.
   */
  verifyToken?: (token: string) => Promise<TokenVerification>
}

/** Where a plain browser visit to the MCP endpoint is sent. */
export const MCP_DOCS_URL = 'https://hitly.net/docs/mcp'

/**
 * OpenAI Apps directory domain-verification route. OpenAI shows a token when
 * the connector is submitted and requires it back, verbatim, from a plain-text
 * GET here on the MCP origin — unauthenticated, without a redirect, and with
 * nothing else in the body. Served from HITLY_OPENAI_APPS_CHALLENGE_TOKEN.
 */
export const OPENAI_APPS_CHALLENGE_PATH = '/.well-known/openai-apps-challenge'

/**
 * True when this looks like a person typing the URL into a browser rather than an
 * MCP client: GET, Accept wants HTML, no credentials, and not an SSE stream request
 * (MCP clients may send `text/event-stream` together with `text/html`).
 */
export function isBrowserVisit(req: IncomingMessage): boolean {
  if (req.method !== 'GET') return false
  // ANY Authorization header counts as a credential attempt, even an empty
  // or whitespace-only one: a machine sent a header, this is not a person
  // pasting the URL into a browser.
  if (req.headers.authorization !== undefined) return false
  const accept = (req.headers.accept ?? '').toLowerCase()
  return accept.includes('text/html') && !accept.includes('text/event-stream')
}

export function extractApiKey(header: string | undefined): { key: string } | { error: 'missing' | 'invalid' } {
  const bearer = extractBearer(header)
  if ('error' in bearer) return bearer
  if (bearer.kind === 'apikey') return { key: bearer.key }
  return { error: 'invalid' }
}

function bearerChallenge(config: McpConfig): string {
  const base = 'Bearer realm="hitly-mcp"'
  return config.publicUrl ? `${base}, resource_metadata="${config.publicUrl}${PROTECTED_RESOURCE_PATH}"` : base
}

/**
 * Stable rate-limit subject for a request. Keys hash to their usual client
 * id; delegated tokens hash to the client address (X-Forwarded-For's first
 * hop behind a proxy, else the socket address) so rotating presented tokens
 * cannot mint a fresh budget.
 */
export function rateLimitSubjectFor(req: IncomingMessage, auth: Bearer): string {
  if ('kind' in auth && auth.kind === 'apikey') return clientIdFor(auth.key)
  const xff = req.headers['x-forwarded-for']
  const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim()
  return clientIdFor(`addr:${first || req.socket.remoteAddress || 'unknown'}`)
}

/**
 * The fixed security headers applied to every response of the MCP server (see
 * createMcpHttpServer). JSON/API server: nothing to load or frame, so the
 * strictest policy; `frame-ancestors 'none'` covers X-Frame-Options. HSTS is
 * not here — it comes from config (HITLY_MCP_HSTS, see config.ts).
 */
export const MCP_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers })
  res.end(JSON.stringify(body))
}

/**
 * Plain-text sibling of sendJson, for a body the caller must receive byte for
 * byte: no JSON encoding, no trailing newline.
 */
function sendText(res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  })
  res.end(body)
}

function jsonRpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}) {
  sendJson(res, status, { jsonrpc: '2.0', error: { code, message }, id: null }, headers)
}

async function readBody(req: IncomingMessage): Promise<{ ok: true; body: unknown } | { ok: false; status: number; message: string }> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = chunk as Buffer
    size += buf.length
    if (size > MAX_BODY_BYTES) return { ok: false, status: 413, message: 'Request body too large' }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return { ok: false, status: 400, message: 'JSON-RPC body required' }
  try {
    return { ok: true, body: JSON.parse(text) }
  } catch {
    return { ok: false, status: 400, message: 'Parse error' }
  }
}

export function buildMcpServer(config: McpConfig, apiKey: string, deps: ServerDeps, logger: Logger) {
  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
      // Display identity for connector lists (Grok, Claude, ChatGPT). `name`
      // stays lowercase: it is the identifier clients key allowlists on.
      title: SERVER_TITLE,
      websiteUrl: WEBSITE_URL,
      icons: serverIcons(config.publicUrl ?? MCP_PUBLIC_ORIGIN),
    },
    {
      instructions:
        'HITLy routes asks to a human reviewer. request_approval and ask_user return immediately with state pending; the outcome is available later from get_decision. Pending, rejected, ignored, cancelled and expired are not approvals. If the person edited the action before approving, get_decision includes editedArgs: the full action arguments as the person approved them. For ask_user, get_decision includes the typed answer as answer {kind, value}. Optional callback_url (https) receives a POST when the request is decided or answered; optional cb_auth_token is sent with that callback so the receiver can verify it. When callback_url is omitted, no callback is made to you, so read the outcome with get_decision. The callback is a notification; get_decision holds the authoritative status. Each ask_user covers one question; multi-field forms are not supported.',
    },
  )
  const host = deps.hostFor ? deps.hostFor(apiKey) : new HttpHostClient(config.apiUrl, apiKey, deps.fetchImpl)
  registerTools(server, { config, host, logger, clientId: clientIdFor(apiKey), now: deps.now })
  return server
}

/**
 * Streamable HTTP MCP endpoint at /mcp, stateless (no MCP session state; every POST
 * carries its own API key), so a restart never loses anything: create-once lives on
 * the host. Also serves GET /healthz and the no-op callback sink.
 *
 * Musts (MCP spec) enforced here: Origin validation with an allowlist, Host
 * validation while bound to loopback (DNS-rebinding defence), and a per-API-key rate
 * limit answering 429 with Retry-After. OPTIONS /mcp is answered with a CORS
 * preflight for allowlisted browser connector origins (ChatGPT, Claude, Grok);
 * their POST responses (200 and 401 alike) echo the canonical origin so the
 * browser client can read the answer.
 */
export function createMcpHttpServer(config: McpConfig, deps: ServerDeps = {}): Server {
  const logger = deps.logger ?? createLogger()
  const loopbackBound = isLoopbackBind(config.listenHost)
  const originPolicy = {
    allowedOrigins: new Set(config.allowedOrigins),
    publicUrlOrigin: config.publicUrlOrigin,
    loopbackBound,
  }
  const memoryLimiter = createRateLimiter(config.rateLimit, config.rateWindowMs, deps.rateNow ?? Date.now)
  const securityHeaders: Record<string, string> = {
    ...(config.hsts ? { 'strict-transport-security': config.hsts } : {}),
    ...MCP_SECURITY_HEADERS,
  }
  const rateAcquire: McpRateAcquire =
    deps.rateAcquire ??
    (async (clientId: string) => {
      const budget = memoryLimiter.tryConsume(clientId)
      return budget.ok ? { ok: true, retryAfterMs: 0 } : { ok: false, retryAfterMs: budget.retryAfterMs }
    })
  return createServer(async (req, res) => {
    const started = Date.now()
    res.on('finish', () => {
      logger.log({ event: 'http', status: res.statusCode, latencyMs: Date.now() - started })
    })
    // Security headers on every response (writeHead merges with these).
    for (const [name, value] of Object.entries(securityHeaders)) res.setHeader(name, value)
    const url = new URL(req.url ?? '/', 'http://localhost')
    try {
      if (url.pathname === '/healthz' && req.method === 'GET') {
        sendJson(res, 200, { status: 'ok' })
        return
      }
      if (url.pathname === '/callbacks/noop') {
        // Sink for requests made without callback_url. Body is discarded unread.
        req.resume()
        res.writeHead(req.method === 'POST' ? 204 : 405).end()
        return
      }
      if ((url.pathname === MCP_PATH || url.pathname === `${MCP_PATH}/`) && isBrowserVisit(req)) {
        // A person opened the machine endpoint in a browser: point them at the docs.
        logger.log({ event: 'browser_redirect' })
        res.writeHead(302, { location: MCP_DOCS_URL, 'cache-control': 'no-store' }).end()
        return
      }
      if (url.pathname === PROTECTED_RESOURCE_PATH && req.method === 'GET') {
        const metadata = protectedResourceMetadata(config)
        if (!metadata) {
          sendJson(res, 404, { error: 'Not found' })
          return
        }
        sendJson(res, 200, metadata, { 'www-authenticate': bearerChallenge(config) })
        return
      }
      if (url.pathname === OPENAI_APPS_CHALLENGE_PATH && req.method === 'GET') {
        // OpenAI directory domain verification. Public like the metadata and
        // brand routes (unauthenticated, outside the rate limiter), and never
        // logged beyond the status line: the body IS the credential. Any other
        // method, and an unconfigured deployment, fall through to the 404 below.
        if (!config.openaiAppsChallengeToken) {
          sendJson(res, 404, { error: 'Not found' })
          return
        }
        sendText(res, 200, config.openaiAppsChallengeToken)
        return
      }
      if (req.method === 'GET') {
        const brandAsset = findBrandAsset(url.pathname)
        if (brandAsset) {
          // Brand imagery is public: unauthenticated and outside the rate
          // limiter, so a client can render the connector tile before it has
          // any credentials. Any method other than GET falls through to 404.
          const bytes = brandAssetBytes(brandAsset)
          res.writeHead(200, {
            'content-type': brandAsset.contentType,
            'content-length': bytes.length,
            'cache-control': 'public, max-age=86400',
            'x-content-type-options': 'nosniff',
          })
          res.end(bytes)
          return
        }
      }
      // The endpoint answers at /mcp and /mcp/ alike (the browser redirect
      // above already treats them as one); everything else is unknown.
      const mcpPath = url.pathname === `${MCP_PATH}/` ? MCP_PATH : url.pathname
      if (mcpPath !== MCP_PATH) {
        sendJson(res, 404, { error: 'Not found' })
        return
      }
      if (req.method === 'OPTIONS') {
        // CORS preflight for browser connector clients (ChatGPT, Claude, Grok).
        // The preflight carries no credentials — it is answered before auth, so
        // it must pass the same Host and Origin gates as POST first, and the
        // allow-origin header only ever carries the canonical allowed origin
        // (never the raw header, never a wildcard): a disallowed origin gets
        // the same 403 as on POST, with no CORS headers to read.
        if (loopbackBound && !hostHeaderAllowed(req.headers.host)) {
          req.resume()
          logger.log({ event: 'auth', status: 'host_denied' })
          jsonRpcError(res, 403, -32003, 'Forbidden: Host not allowed')
          return
        }
        const decision = originDecision(req.headers.origin, originPolicy)
        if (!decision.ok) {
          req.resume()
          logger.log({ event: 'auth', status: 'origin_denied' })
          jsonRpcError(res, 403, -32003, 'Forbidden: Origin not allowed')
          return
        }
        req.resume()
        res.writeHead(204, {
          // No-Origin requests are allowed (server-to-server) but have nothing
          // to echo: send no access-control-allow-origin at all.
          ...(decision.echo ? { 'access-control-allow-origin': decision.echo } : {}),
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id',
          // The 401 OAuth challenge is only usable by the browser client if it
          // may read the header.
          'access-control-expose-headers': 'WWW-Authenticate',
          'access-control-max-age': '600',
          vary: 'Origin',
          'cache-control': 'no-store',
        })
        res.end()
        return
      }
      if (req.method !== 'POST') {
        // Stateless server: no server-initiated SSE stream and no sessions to delete.
        jsonRpcError(res, 405, -32000, 'Method not allowed', { allow: 'POST' })
        return
      }
      // DNS-rebinding defences run before any credential is handled.
      if (loopbackBound && !hostHeaderAllowed(req.headers.host)) {
        req.resume()
        logger.log({ event: 'auth', status: 'host_denied' })
        jsonRpcError(res, 403, -32003, 'Forbidden: Host not allowed')
        return
      }
      const decision = originDecision(req.headers.origin, originPolicy)
      if (!decision.ok) {
        req.resume()
        logger.log({ event: 'auth', status: 'origin_denied' })
        jsonRpcError(res, 403, -32003, 'Forbidden: Origin not allowed')
        return
      }
      if (decision.echo) {
        // A browser connector client is waiting on this response — the 401
        // OAuth challenge included — so every POST answer to an allowlisted
        // origin carries the CORS headers: the canonical origin echoed
        // (never '*' and never the raw header), Vary so caches key on the
        // Origin, and the response headers the client may read. There is no
        // Access-Control-Allow-Credentials anywhere: the credential here is
        // the Authorization header, not cookies.
        res.setHeader('access-control-allow-origin', decision.echo)
        res.setHeader('vary', 'Origin')
        res.setHeader('access-control-expose-headers', 'WWW-Authenticate, Mcp-Session-Id')
      }
      const auth = extractBearer(req.headers.authorization)
      if ('error' in auth) {
        req.resume()
        logger.log({ event: 'auth', status: auth.error === 'missing' ? 'missing_key' : 'invalid_key' })
        jsonRpcError(res, 401, -32001, auth.error === 'missing' ? 'Missing API key' : 'Invalid API key', {
          'www-authenticate': bearerChallenge(config),
        })
        return
      }
      // Rate-limit subject: API keys keep their own per-key identity; a
      // delegated token is billed to the CLIENT ADDRESS instead of the
      // presented credential — tokens are attacker-chosen strings, so keying
      // on them would let a caller mint a fresh budget with every guessed
      // token shape.
      const clientId = rateLimitSubjectFor(req, auth)
      const budget = await rateAcquire(clientId)
      if (!budget.ok) {
        req.resume()
        const retryAfterSec = Math.max(1, Math.ceil(budget.retryAfterMs / 1000))
        logger.log({ event: 'rate_limit', clientId, status: 'rate_limited' })
        jsonRpcError(res, 429, -32005, 'Rate limit exceeded; retry later', { 'retry-after': String(retryAfterSec) })
        return
      }
      // A delegated token is verified with the host before anything else runs.
      // The presented credential itself — key or token — is what downstream
      // calls carry; the host re-checks tokens per request, so no secret
      // needs to be swapped in or held by the MCP server.
      const apiKey = auth.kind === 'apikey' ? auth.key : auth.token
      if (auth.kind === 'token') {
        const verified = await (deps.verifyToken ?? ((token) => verifyDelegatedToken(config, token, deps.fetchImpl)))(auth.token)
        if (!verified.ok) {
          req.resume()
          if (verified.status === 429) {
            // The host says this deployment is over budget: pass the 429 and
            // its Retry-After through rather than disguising it as a 401.
            const retryAfterSec = Math.max(1, Math.ceil((verified.retryAfterMs ?? 60_000) / 1000))
            logger.log({ event: 'auth', status: 'host_rate_limited' })
            jsonRpcError(res, 429, -32005, 'HITLy host rate limit exceeded; retry later', { 'retry-after': String(retryAfterSec) })
            return
          }
          logger.log({ event: 'auth', status: verified.status === 502 ? 'host_unreachable' : 'invalid_token' })
          jsonRpcError(res, verified.status === 502 ? 502 : 401, -32001, verified.status === 502 ? 'HITLy host unreachable' : 'Invalid access token', {
            'www-authenticate': bearerChallenge(config),
          })
          return
        }
      }
      const parsed = await readBody(req)
      if (!parsed.ok) {
        jsonRpcError(res, parsed.status, -32700, parsed.message)
        return
      }
      const server = buildMcpServer(config, apiKey, deps, logger)
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.on('close', () => {
        void transport.close()
        void server.close()
      })
      await server.connect(transport)
      await transport.handleRequest(req, res, parsed.body)
    } catch {
      if (!res.headersSent) jsonRpcError(res, 500, -32603, 'Internal error')
    }
  })
}
