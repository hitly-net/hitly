import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

/**
 * Prod-build security headers on the inbox app (issue #310): the shared
 * helper's catch-all rule must come FIRST so the existing per-route
 * Referrer-Policy rules on token-bearing routes still win, and dev/test mode
 * must stay header-free.
 */

type HeaderRule = {
  source: string
  has?: { type: string; key: string }[]
  headers: { key: string; value: string }[]
}

const SRC = 'https://analytics.example/js/script.js'
const ORIGIN = 'https://analytics.example'
const KEYS = ['NODE_ENV', 'HITLY_TELEMETRY', 'NEXT_PUBLIC_PLAUSIBLE_DOMAIN', 'NEXT_PUBLIC_PLAUSIBLE_SRC', 'HITLY_HSTS']

async function headerRules(env: Record<string, string | undefined>): Promise<HeaderRule[]> {
  const saved = { ...process.env }
  try {
    for (const key of KEYS) delete process.env[key]
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined) process.env[key] = value
    }
    // Import inside the async fn (as lib/invite-pages.test.ts does): this
    // package is CJS, so esbuild rejects top-level await around the ESM config.
    const configPath = '../next.config.mjs'
    const config = (await import(configPath)) as { default: { headers: () => Promise<HeaderRule[]> } }
    return await config.default.headers()
  } finally {
    process.env = saved
  }
}

const prod = { NODE_ENV: 'production' } as const

const REFERRER_RULES: { source: string; has?: HeaderRule['has'] }[] = [
  { source: '/reset-password' },
  { source: '/verify-email' },
  { source: '/verify-email-change' },
  { source: '/invite/:token*' },
  { source: '/signup', has: [{ type: 'query', key: 'invite' }] },
]

describe('prod security headers', () => {
  it('puts the catch-all rule first with the four headers in order', async () => {
    const rules = await headerRules(prod)
    const [first, ...rest] = rules
    assert.equal(first.source, '/:path*')
    assert.deepEqual(
      first.headers.map((h) => h.key),
      ['Strict-Transport-Security', 'Content-Security-Policy-Report-Only', 'X-Frame-Options', 'X-Content-Type-Options'],
    )
    // The global rule must not carry a Referrer-Policy that would shadow the routes below.
    assert.ok(!first.headers.some((h) => h.key === 'Referrer-Policy'))
    assert.equal(rest.length, REFERRER_RULES.length)
  })

  it('HSTS is max-age=300 with no includeSubDomains or preload, and HITLY_HSTS can turn it off', async () => {
    const [rule] = await headerRules(prod)
    const hsts = rule.headers.find((h) => h.key === 'Strict-Transport-Security')?.value
    assert.equal(hsts, 'max-age=300')
    assert.doesNotMatch(hsts ?? '', /includeSubDomains|preload/i)
    const [off] = await headerRules({ ...prod, HITLY_HSTS: 'off' })
    assert.ok(!off.headers.some((h) => h.key === 'Strict-Transport-Security'))
  })

  it('CSP is Report-Only and takes the analytics origin from NEXT_PUBLIC_PLAUSIBLE_SRC alone', async () => {
    const [without] = await headerRules(prod)
    assert.ok(!without.headers.some((h) => h.key === 'Content-Security-Policy'))
    const cspOff = without.headers.find((h) => h.key === 'Content-Security-Policy-Report-Only')?.value ?? ''
    assert.doesNotMatch(cspOff, /https?:/)
    assert.match(cspOff, /default-src 'self'/)
    assert.match(cspOff, /frame-ancestors 'none'/)
    // Unlike apps/web there is no telemetry switch here: if the operator bakes
    // a Plausible src in, the CSP matches what the page actually loads.
    const [withSrc] = await headerRules({ ...prod, NEXT_PUBLIC_PLAUSIBLE_SRC: SRC, HITLY_TELEMETRY: 'off' })
    const csp = withSrc.headers.find((h) => h.key === 'Content-Security-Policy-Report-Only')?.value ?? ''
    assert.match(csp, new RegExp(`script-src 'self' 'unsafe-inline' ${ORIGIN.replace(/\./g, '\\.')}(;|$)`))
  })

  it('sends X-Frame-Options DENY and nosniff', async () => {
    const [rule] = await headerRules(prod)
    assert.equal(rule.headers.find((h) => h.key === 'X-Frame-Options')?.value, 'DENY')
    assert.equal(rule.headers.find((h) => h.key === 'X-Content-Type-Options')?.value, 'nosniff')
  })
})

describe('token-bearing routes keep their exact no-referrer rules', () => {
  it('the five per-route Referrer-Policy entries survive unchanged', async () => {
    const rules = await headerRules(prod)
    for (const expected of REFERRER_RULES) {
      const rule = rules.find((r) => r.source === expected.source)
      assert.ok(rule, `a rule exists for ${expected.source}`)
      assert.deepEqual(rule.headers, [{ key: 'Referrer-Policy', value: 'no-referrer' }])
      assert.deepEqual(rule.has, expected.has)
    }
  })
})

describe('dev and test mode', () => {
  it('sends no security headers, only the Referrer-Policy rules', async () => {
    for (const mode of ['development', 'test']) {
      const rules = await headerRules({ NODE_ENV: mode })
      assert.ok(!rules.some((r) => r.source === '/:path*'))
      assert.equal(rules.length, REFERRER_RULES.length)
    }
  })
})
