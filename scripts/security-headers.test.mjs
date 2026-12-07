import test from 'node:test'
import assert from 'node:assert/strict'
import { securityHeaderRules, reportOnlyCsp, resolveHsts, HSTS_VALUE } from './security-headers.mjs'

const prod = { NODE_ENV: 'production', NEXT_PUBLIC_PLAUSIBLE_SRC: 'https://analytics.example/js/script.js' }

test('no headers outside production', () => {
  assert.deepEqual(securityHeaderRules({ NODE_ENV: 'development' }), [])
})

test('HSTS is max-age=300 with no includeSubDomains or preload', () => {
  assert.equal(HSTS_VALUE, 'max-age=300')
  const [rule] = securityHeaderRules(prod)
  const hsts = rule.headers.find((h) => h.key === 'Strict-Transport-Security').value
  assert.doesNotMatch(hsts, /includeSubDomains|preload/i)
})

test('CSP takes the Plausible origin from env and is Report-Only', () => {
  const [rule] = securityHeaderRules(prod)
  assert.ok(rule.headers.some((h) => h.key === 'Content-Security-Policy-Report-Only'))
  assert.ok(!rule.headers.some((h) => h.key === 'Content-Security-Policy'))
  const csp = reportOnlyCsp(prod)
  assert.match(csp, /script-src 'self' 'unsafe-inline' https:\/\/analytics\.example(;|$)/)
  assert.match(csp, /connect-src 'self' https:\/\/analytics\.example/)
  assert.match(csp, /frame-ancestors 'none'/)
})

test('CSP has no third-party origin when Plausible is unset or invalid', () => {
  for (const v of [undefined, '', 'not a url']) {
    const csp = reportOnlyCsp({ NODE_ENV: 'production', NEXT_PUBLIC_PLAUSIBLE_SRC: v })
    assert.doesNotMatch(csp, /https?:/)
  }
})

test('X-Frame-Options DENY and nosniff, no global Referrer-Policy', () => {
  const [rule] = securityHeaderRules(prod)
  assert.equal(rule.headers.find((h) => h.key === 'X-Frame-Options').value, 'DENY')
  assert.equal(rule.headers.find((h) => h.key === 'X-Content-Type-Options').value, 'nosniff')
  assert.ok(!rule.headers.some((h) => h.key === 'Referrer-Policy'))
})

// Self-host requirement: HSTS can be switched off or replaced via HITLY_HSTS.
test('HITLY_HSTS unset keeps the default max-age=300', () => {
  assert.equal(resolveHsts({}), HSTS_VALUE)
  assert.equal(resolveHsts(prod), HSTS_VALUE)
})

test('HITLY_HSTS off omits only HSTS and keeps the other three headers', () => {
  for (const v of ['off', '0', 'false', 'none', '', '  OFF  ']) {
    const [rule] = securityHeaderRules({ ...prod, HITLY_HSTS: v })
    assert.ok(
      !rule.headers.some((h) => h.key === 'Strict-Transport-Security'),
      `expected no HSTS header for HITLY_HSTS=${JSON.stringify(v)}`,
    )
    assert.deepEqual(
      rule.headers.map((h) => h.key),
      ['Content-Security-Policy-Report-Only', 'X-Frame-Options', 'X-Content-Type-Options'],
    )
  }
})

test('HITLY_HSTS any other value is used verbatim', () => {
  assert.equal(resolveHsts({ HITLY_HSTS: 'max-age=31536000; includeSubDomains' }), 'max-age=31536000; includeSubDomains')
  const [rule] = securityHeaderRules({ ...prod, HITLY_HSTS: ' max-age=63072000; preload ' })
  assert.equal(rule.headers.find((h) => h.key === 'Strict-Transport-Security').value, 'max-age=63072000; preload')
})

// apps/web gates the Plausible script on HITLY_TELEMETRY plus domain and src
// (lib/telemetry.ts plausibleScript), so its CSP must only allow the origin when
// the script would actually load. apps/app has no first-party analytics and
// keys off NEXT_PUBLIC_PLAUSIBLE_SRC alone.
const webProd = {
  NODE_ENV: 'production',
  HITLY_TELEMETRY: '1',
  NEXT_PUBLIC_PLAUSIBLE_DOMAIN: 'hitly.example',
  NEXT_PUBLIC_PLAUSIBLE_SRC: 'https://analytics.example/js/script.js',
}

test('telemetry-gated CSP carries the origin only when the script would load', () => {
  assert.match(reportOnlyCsp(webProd, { telemetryGated: true }), /https:\/\/analytics\.example/)
  for (const env of [
    { ...webProd, HITLY_TELEMETRY: undefined },
    { ...webProd, HITLY_TELEMETRY: '0' },
    { ...webProd, HITLY_TELEMETRY: 'yes' },
    { ...webProd, NEXT_PUBLIC_PLAUSIBLE_DOMAIN: '' },
  ]) {
    assert.doesNotMatch(reportOnlyCsp(env, { telemetryGated: true }), /https?:/)
    const [rule] = securityHeaderRules(env, { telemetryGated: true })
    assert.doesNotMatch(rule.headers.find((h) => h.key === 'Content-Security-Policy-Report-Only').value, /https?:/)
  }
})

test('ungated CSP keys off NEXT_PUBLIC_PLAUSIBLE_SRC alone', () => {
  // The prod fixture has no HITLY_TELEMETRY at all, and an off value changes nothing.
  assert.match(reportOnlyCsp(prod), /https:\/\/analytics\.example/)
  assert.match(reportOnlyCsp({ ...prod, HITLY_TELEMETRY: 'off' }), /https:\/\/analytics\.example/)
})
