/**
 * Security response headers for the Next.js apps (apps/app, apps/web).
 * Production builds only: `next dev` needs eval and websockets, and a browser
 * ignores HSTS on plain http anyway.
 *
 * - HSTS starts at max-age=300 (5 minutes), no includeSubDomains, no preload.
 *   Raise it in a later change once every subdomain is confirmed HTTPS-only.
 *   Self-hosts that terminate TLS elsewhere (or serve plain HTTP) can set
 *   HITLY_HSTS=off to omit it, or HITLY_HSTS=<value> to replace it; the value
 *   is baked at build time, so changing it requires a rebuild.
 * - CSP is Report-Only until the violations have been reviewed. The only
 *   third-party origin is the Plausible script origin, taken from
 *   NEXT_PUBLIC_PLAUSIBLE_SRC (nothing hard-coded).
 * - X-Frame-Options DENY mirrors frame-ancestors 'none' for older browsers.
 */
export const HSTS_VALUE = 'max-age=300'

const HSTS_DISABLED = new Set(['', 'off', '0', 'false', 'none'])

/**
 * Self-host override for Strict-Transport-Security (issue #310): unset keeps
 * the default; `off`/`0`/`false`/`none`/empty omits the header and keeps the
 * other security headers; anything else is emitted verbatim (surrounding
 * whitespace trimmed).
 */
export function resolveHsts(env = process.env) {
  const raw = env.HITLY_HSTS
  if (raw === undefined || raw === null) return HSTS_VALUE
  const value = String(raw).trim()
  return HSTS_DISABLED.has(value.toLowerCase()) ? null : value
}

function telemetryEnabled(env) {
  const value = env.HITLY_TELEMETRY?.trim()
  return value === '1' || value === 'true'
}

function plausibleOrigin(env, { telemetryGated = false } = {}) {
  // apps/web only loads the Plausible script when HITLY_TELEMETRY is on and
  // both NEXT_PUBLIC_PLAUSIBLE_DOMAIN and _SRC are set (lib/telemetry.ts
  // plausibleScript); its CSP must not open an origin the build never loads.
  // apps/app has no first-party analytics, so it keys off the src alone.
  if (telemetryGated && !telemetryEnabled(env)) return null
  if (telemetryGated && !env.NEXT_PUBLIC_PLAUSIBLE_DOMAIN?.trim()) return null
  const src = env.NEXT_PUBLIC_PLAUSIBLE_SRC?.trim()
  if (!src) return null
  try {
    return new URL(src).origin
  } catch {
    return null
  }
}

export function reportOnlyCsp(env = process.env, options = {}) {
  const analytics = plausibleOrigin(env, options)
  const a = analytics ? ` ${analytics}` : ''
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${a}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${a}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join('; ')
}

/**
 * One catch-all rule for Next `headers()`. Put it FIRST in the returned array:
 * Next applies matching rules in order and a later rule with the same key
 * overrides an earlier one, so the existing per-route
 * `Referrer-Policy: no-referrer` entries keep winning. No global
 * Referrer-Policy is set here for the same reason.
 *
 * `{ telemetryGated: true }` (apps/web) additionally requires the marketing
 * telemetry switch to be on before the Plausible origin enters the CSP.
 */
export function securityHeaderRules(env = process.env, options = {}) {
  if (env.NODE_ENV !== 'production') return []
  const headers = []
  const hsts = resolveHsts(env)
  if (hsts) headers.push({ key: 'Strict-Transport-Security', value: hsts })
  headers.push(
    { key: 'Content-Security-Policy-Report-Only', value: reportOnlyCsp(env, options) },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
  )
  return [{ source: '/:path*', headers }]
}
