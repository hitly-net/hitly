/**
 * Runtime configuration for the HITLy MCP server. Everything comes from env so the
 * same build runs behind any reverse proxy: the proxy targets HITLY_MCP_HOST:HITLY_MCP_PORT.
 */

import { normaliseOrigin } from './security.ts'

export const DEFAULT_PORT = 3006
export const DEFAULT_LISTEN_HOST = '127.0.0.1'
export const DEFAULT_API_URL = 'https://cloud.hitly.net'
export const MCP_PATH = '/mcp'
/**
 * Documented default window when the caller passes no deadline. The HOST owns
 * the stored expiry (host default chain: rule SLA > project timeout > 24h);
 * the MCP server never synthesises it. This constant exists only to pin the
 * documented value and keep MCP and the host's DEFAULT_REQUEST_WINDOW_MS in
 * lockstep (asserted in tools.test.ts).
 */
export const DEFAULT_DEADLINE_MS = 24 * 60 * 60 * 1000
/** Deadline cap: a bot cannot schedule an ask further out than 30 days. */
export const MAX_DEADLINE_MS = 30 * 24 * 60 * 60 * 1000
export const MAX_BODY_BYTES = 1024 * 1024
/** Per-API-key request budget per window (PM ruling: required before dogfood). */
export const DEFAULT_RATE_LIMIT = 120
export const DEFAULT_RATE_WINDOW_MS = 60_000
/**
 * Default Strict-Transport-Security value. Deliberately short (5 minutes, no
 * includeSubDomains/preload): the header is a commitment, and it is raised only
 * after production traffic is verified. HITLY_MCP_HSTS overrides it.
 */
export const DEFAULT_HSTS_VALUE = 'max-age=300'

/**
 * Browser origins of the MCP connector clients that connect from a web page
 * (ChatGPT, Claude, Grok). Always allowed on /mcp, in addition to
 * HITLY_MCP_ALLOWED_ORIGINS entries: the Origin gate is a DNS-rebinding
 * defence, not authentication — every request still needs Authorization, and
 * the loopback Host check is unaffected. Operators can add further origins
 * with HITLY_MCP_ALLOWED_ORIGINS; there is no way to drop these defaults.
 */
export const DEFAULT_ALLOWED_ORIGINS = ['https://chatgpt.com', 'https://claude.ai', 'https://claude.com', 'https://grok.com'] as const

/**
 * Host features that land in M0 / M0h. Until a capability is switched on, the server
 * refuses (or reports "not supported by host") instead of pretending it works.
 */
export const HOST_CAPABILITIES = [
  'cb_auth_token', // M0h: Bearer callback auth stored encrypted, never echoed
  'expires_at', // M0: host honours the requested deadline on HTTP ingest
] as const
export type HostCapability = (typeof HOST_CAPABILITIES)[number]

export interface McpConfig {
  listenHost: string
  port: number
  /** Base URL of the HITLy host HTTP API (no trailing slash). */
  apiUrl: string
  /** Base URL used to build reviewer links (`/inbox/:id`). */
  appUrl: string
  /**
   * Public origin of this MCP server (e.g. the URL the reverse proxy serves).
   * Used only for the /mcp Origin allowlist (its origin is always allowed).
   * It is never used to synthesise a resumeUrl: requests without callback_url
   * store no resumeUrl, so HITLy makes no callback to the requester and never
   * falls back to this server's URL. Only an explicit operator opt-in on a
   * registered callback can receive such decisions - never a callback to the bot.
   */
  publicUrl?: string
  /** Origin of publicUrl, when set; auto-allowed on /mcp. */
  publicUrlOrigin?: string
  /** Exact origins from HITLY_MCP_ALLOWED_ORIGINS, plus DEFAULT_ALLOWED_ORIGINS (besides loopback when bound to it). */
  allowedOrigins: string[]
  /** Requests per key per window; 0 disables. */
  rateLimit: number
  rateWindowMs: number
  /**
   * Optional Postgres connection string (HITLY_MCP_DATABASE_URL). When set,
   * the per-key budget counts into the shared rate_limit_buckets table (same
   * table the app uses), so the limit holds across MCP replicas; unset keeps
   * the per-process limiter. The limiter never blocks on the database: on any
   * query error it counts in process and logs one line.
   */
  rateDatabaseUrl?: string
  /**
   * Base URL of the OAuth authorization server that mints delegated access
   * tokens (HITLY_MCP_OAUTH_ISSUER; HITLY Cloud). Advertised in the protected
   * resource metadata; defaults to apiUrl when unset.
   */
  oauthIssuerUrl?: string
  /**
   * Shared secret (HITLY_MCP_VERIFY_TOKEN_SECRET) proving verify-token calls
   * come from this MCP deployment. The host route fails closed without its
   * half of the pair; unset here means the delegated flow will not start.
   */
  verifyTokenSecret?: string
  /**
   * Strict-Transport-Security value to emit on every response (HITLY_MCP_HSTS).
   * Unset → DEFAULT_HSTS_VALUE; `off`/`0`/`false`/`none`/empty → undefined,
   * meaning send no HSTS header (plain-HTTP self-host deployments); any other
   * value is sent verbatim (trimmed). Other security headers are unaffected.
   */
  hsts?: string
  /**
   * Domain-verification token OpenAI shows when this connector is submitted to
   * the ChatGPT Apps directory (HITLY_OPENAI_APPS_CHALLENGE_TOKEN). Served
   * verbatim at GET /.well-known/openai-apps-challenge; unset means that route
   * answers 404. Shared with the web app on purpose — one secret configures
   * both hostnames OpenAI is allowed to check.
   */
  openaiAppsChallengeToken?: string
  capabilities: Set<HostCapability>
}

function trimUrl(value: string) {
  return value.trim().replace(/\/+$/, '')
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_PORT
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('HITLY_MCP_PORT must be an integer between 0 and 65535')
  }
  return port
}

function parseAllowedOrigins(raw: string | undefined): string[] {
  const out = new Set<string>(DEFAULT_ALLOWED_ORIGINS)
  if (!raw?.trim()) return [...out]
  for (const item of raw.split(',')) {
    const trimmed = item.trim()
    if (!trimmed) continue
    const normalised = normaliseOrigin(trimmed)
    if (normalised === null) {
      throw new Error(`HITLY_MCP_ALLOWED_ORIGINS entries must be http(s) origins without a path, got: ${trimmed}`)
    }
    out.add(normalised)
  }
  return [...out]
}

function parseRate(raw: string | undefined, fallback: number, name: string, min: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer of at least ${min}`)
  }
  return value
}

const HSTS_DISABLED = new Set(['', 'off', '0', 'false', 'none'])

export function parseHsts(raw: string | undefined): string | undefined {
  if (raw === undefined) return DEFAULT_HSTS_VALUE
  const value = raw.trim()
  return HSTS_DISABLED.has(value.toLowerCase()) ? undefined : value
}

export function loadConfig(env: Record<string, string | undefined> = process.env): McpConfig {
  const apiUrl = trimUrl(env.HITLY_API_URL || DEFAULT_API_URL)
  const appUrl = trimUrl(env.HITLY_APP_URL || apiUrl)
  const publicUrl = env.HITLY_MCP_PUBLIC_URL?.trim() ? trimUrl(env.HITLY_MCP_PUBLIC_URL) : undefined
  const capabilities = new Set<HostCapability>()
  for (const item of (env.HITLY_HOST_CAPABILITIES ?? '').split(',')) {
    const name = item.trim()
    if (!name) continue
    if (!(HOST_CAPABILITIES as readonly string[]).includes(name)) {
      throw new Error(`Unknown HITLY_HOST_CAPABILITIES entry: ${name}`)
    }
    capabilities.add(name as HostCapability)
  }
  return {
    listenHost: env.HITLY_MCP_HOST?.trim() || DEFAULT_LISTEN_HOST,
    port: parsePort(env.HITLY_MCP_PORT),
    apiUrl,
    appUrl,
    publicUrl,
    publicUrlOrigin: publicUrl ? new URL(publicUrl).origin : undefined,
    allowedOrigins: parseAllowedOrigins(env.HITLY_MCP_ALLOWED_ORIGINS),
    rateLimit: parseRate(env.HITLY_MCP_RATE_LIMIT, DEFAULT_RATE_LIMIT, 'HITLY_MCP_RATE_LIMIT', 0),
    rateWindowMs: parseRate(env.HITLY_MCP_RATE_LIMIT_WINDOW_MS, DEFAULT_RATE_WINDOW_MS, 'HITLY_MCP_RATE_LIMIT_WINDOW_MS', 1),
    rateDatabaseUrl: env.HITLY_MCP_DATABASE_URL?.trim() || undefined,
    oauthIssuerUrl: env.HITLY_MCP_OAUTH_ISSUER?.trim() ? trimUrl(env.HITLY_MCP_OAUTH_ISSUER) : undefined,
    verifyTokenSecret: env.HITLY_MCP_VERIFY_TOKEN_SECRET?.trim() || undefined,
    openaiAppsChallengeToken: env.HITLY_OPENAI_APPS_CHALLENGE_TOKEN?.trim() || undefined,
    hsts: parseHsts(env.HITLY_MCP_HSTS),
    capabilities,
  }
}
