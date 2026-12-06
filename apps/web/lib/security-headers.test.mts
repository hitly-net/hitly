import { test } from 'node:test'
import assert from 'node:assert/strict'

await import('./test/preload.mjs')

/**
 * Prod-build security headers on the marketing site (issue #310): the shared
 * helper's single catch-all rule must be wired into next.config.mjs, carry
 * HSTS + Report-Only CSP + XFO + nosniff, and stay out of dev/test mode.
 */

type HeaderRule = { source: string; headers: { key: string; value: string }[] }

const SRC = 'https://analytics.example/js/script.js'
const ORIGIN = 'https://analytics.example'
const KEYS = [
  'NODE_ENV',
  'HITLY_TELEMETRY',
  'NEXT_PUBLIC_PLAUSIBLE_DOMAIN',
  'NEXT_PUBLIC_PLAUSIBLE_SRC',
  'HITLY_HSTS',
]

const config = (await import('../next.config.mjs')) as unknown as {
  default: { headers: () => Promise<HeaderRule[]> }
}

async function headerRules(env: Record<string, string | undefined>): Promise<HeaderRule[]> {
  const saved = { ...process.env }
  try {
    for (const key of KEYS) delete process.env[key]
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined) process.env[key] = value
    }
    return await config.default.headers()
  } finally {
    process.env = saved
  }
}

const prod = { NODE_ENV: 'production' }

test('production sends one catch-all security rule', async () => {
  const rules = await headerRules(prod)
  assert.equal(rules.length, 1)
  const [rule] = rules
  assert.equal(rule.source, '/:path*')
  assert.deepEqual(
    rule.headers.map((h) => h.key),
    ['Strict-Transport-Security', 'Content-Security-Policy-Report-Only', 'X-Frame-Options', 'X-Content-Type-Options'],
  )
})

test('dev and test mode send no security headers', async () => {
  for (const mode of ['development', 'test']) {
    assert.deepEqual(await headerRules({ NODE_ENV: mode }), [])
  }
})

test('HSTS is max-age=300 with no includeSubDomains or preload', async () => {
  const [rule] = await headerRules(prod)
  const hsts = rule.headers.find((h) => h.key === 'Strict-Transport-Security')?.value
  assert.equal(hsts, 'max-age=300')
  assert.doesNotMatch(hsts ?? '', /includeSubDomains|preload/i)
})

test('HITLY_HSTS=off omits only HSTS (self-host behind own TLS)', async () => {
  const [rule] = await headerRules({ ...prod, HITLY_HSTS: 'off' })
  assert.ok(!rule.headers.some((h) => h.key === 'Strict-Transport-Security'))
  assert.equal(rule.headers.length, 3)
})

test('CSP is Report-Only, never enforced', async () => {
  const [rule] = await headerRules(prod)
  assert.ok(rule.headers.some((h) => h.key === 'Content-Security-Policy-Report-Only'))
  assert.ok(!rule.headers.some((h) => h.key === 'Content-Security-Policy'))
  const csp = rule.headers.find((h) => h.key === 'Content-Security-Policy-Report-Only')?.value ?? ''
  assert.match(csp, /default-src 'self'/)
  assert.match(csp, /frame-ancestors 'none'/)
})

test('Plausible origin enters the CSP only when the script would load', async () => {
  // telemetry off (what apps/web/lib/telemetry.ts plausibleScript() checks).
  for (const env of [
    { NEXT_PUBLIC_PLAUSIBLE_SRC: SRC },
    { NEXT_PUBLIC_PLAUSIBLE_SRC: SRC, NEXT_PUBLIC_PLAUSIBLE_DOMAIN: 'hitly.example' },
    { HITLY_TELEMETRY: 'yes', NEXT_PUBLIC_PLAUSIBLE_SRC: SRC, NEXT_PUBLIC_PLAUSIBLE_DOMAIN: 'hitly.example' },
    { HITLY_TELEMETRY: '1', NEXT_PUBLIC_PLAUSIBLE_SRC: SRC },
  ]) {
    const [rule] = await headerRules({ ...prod, ...env })
    const csp = rule.headers.find((h) => h.key === 'Content-Security-Policy-Report-Only')?.value ?? ''
    assert.doesNotMatch(csp, /https?:/, `expected no third-party origin for ${JSON.stringify(env)}`)
  }
  const [rule] = await headerRules({
    ...prod,
    HITLY_TELEMETRY: '1',
    NEXT_PUBLIC_PLAUSIBLE_DOMAIN: 'hitly.example',
    NEXT_PUBLIC_PLAUSIBLE_SRC: SRC,
  })
  const csp = rule.headers.find((h) => h.key === 'Content-Security-Policy-Report-Only')?.value ?? ''
  assert.match(csp, new RegExp(`script-src 'self' 'unsafe-inline' ${ORIGIN.replace(/\./g, '\\.')}(;|$)`))
  assert.match(csp, new RegExp(`connect-src 'self' ${ORIGIN.replace(/\./g, '\\.')}`))
})

test('X-Frame-Options DENY, nosniff, no global Referrer-Policy', async () => {
  const [rule] = await headerRules(prod)
  assert.equal(rule.headers.find((h) => h.key === 'X-Frame-Options')?.value, 'DENY')
  assert.equal(rule.headers.find((h) => h.key === 'X-Content-Type-Options')?.value, 'nosniff')
  assert.ok(!rule.headers.some((h) => h.key === 'Referrer-Policy'))
})
