/**
 * Contract test for the RFC 7591 registration wrapper: the budget keys on
 * the client address only (registration fields are self-declared and
 * rotatable, so they can never mint buckets), the 429 + Retry-After fires
 * BEFORE the delegate runs, and the registrar's response passes through
 * untouched. Only the edition-seam registrar is injected; the wrapper is the
 * real one.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { handleMcpRegisterFactory } from './mcp-register-route'
import { setSharedRateLimiterForTests, type RateLimitDecision } from './rate-limit'
import { applyRestLimit, clientAddressRestSubject, hashRestSubject } from './rest-limit'
import { handleRegisterEndpoint } from '@hitly/cloud/mcp-oauth/routes'

interface Harness {
  handler: (request: Request) => Promise<Response>
  delegateCalls: { body: string | null; url: string }[]
  limiterCalls: { kind: string; subject: string }[]
}

function harness(opts: { denyAfter?: number; delegateStatus?: number } = {}): Harness {
  const h: Harness = {
    handler: async () => new Response(null, { status: 500 }),
    delegateCalls: [],
    limiterCalls: [],
  }
  const delegate = async (request: Request): Promise<Response> => {
    h.delegateCalls.push({ body: request.body ? await request.text() : null, url: new URL(request.url).pathname })
    return new Response('{"client_id":"mcpcl_abc"}', {
      status: opts.delegateStatus ?? 201,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    })
  }
  let acquisitions = 0
  const acquire = async (subject: string): Promise<RateLimitDecision> => {
    h.limiterCalls.push({ kind: 'oauth-register', subject })
    acquisitions += 1
    return opts.denyAfter !== undefined && acquisitions > opts.denyAfter
      ? { allowed: false, retryAfterMs: 45_000, count: acquisitions }
      : { allowed: true, retryAfterMs: 0, count: acquisitions }
  }
  h.handler = handleMcpRegisterFactory({ delegate, acquire })
  return h
}

function registerRequest(body: unknown, forwardedFor?: string): Request {
  return new Request('https://host.hitly.test/api/v1/oauth/register', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
    },
    body: JSON.stringify(body),
  })
}

const META = { client_name: 'Grok Bot', redirect_uris: ['https://grok.example/callback'] }

describe('oauth register wrapper (RFC 7591 abuse budget)', () => {
  it('allowed: delegates the original request and passes the registrar response through', async () => {
    const h = harness()
    const res = await h.handler(registerRequest(META))
    assert.equal(res.status, 201)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await res.json(), { client_id: 'mcpcl_abc' })
    assert.equal(h.delegateCalls.length, 1)
    assert.deepEqual(JSON.parse(h.delegateCalls[0]!.body!), META)
    assert.equal(h.delegateCalls[0]!.url, '/api/v1/oauth/register')
  })

  it('spent budget: 429 + Retry-After before the delegate ever runs', async () => {
    const h = harness({ denyAfter: 0 })
    const res = await h.handler(registerRequest(META))
    assert.equal(res.status, 429)
    assert.equal(res.headers.get('retry-after'), '45')
    assert.equal(h.delegateCalls.length, 0, 'the registrar must not run when the budget is spent')
    assert.equal(h.limiterCalls[0]!.kind, 'oauth-register')
  })

  it('budget keys on the client address only: body changes keep the bucket, address changes move it', async () => {
    const h = harness()
    await h.handler(registerRequest({ ...META, client_name: 'first' }, '203.0.113.7'))
    await h.handler(registerRequest({ ...META, client_name: 'rotated-name', redirect_uris: ['https://other.example/cb'] }, '203.0.113.7'))
    await h.handler(registerRequest(META, '198.51.100.2'))
    assert.equal(h.limiterCalls.length, 3)
    const [a, b, c] = h.limiterCalls.map((call) => call.subject)
    assert.match(a!, /^[0-9a-f]{64}$/, 'subject is hashed, never a raw address')
    assert.equal(a, b, 'self-declared registration fields cannot mint a fresh bucket')
    assert.notEqual(a, c, 'a different client address gets its own bucket')
  })
})

// ---------------------------------------------------------------------------
// #291 M2: every harness above injects its own acquirer, so it can never
// catch the wrapper wired to the WRONG family or a drifted rule. These tests
// inject NO acquire: the request must reach the process-wide shared limiter
// as the real `oauth-register` family with the shipped 10/hour rule.
// ---------------------------------------------------------------------------

interface SharedCall {
  route: string
  subject: string
  rule: { limit: number; windowMs: number }
}

const OAUTH_REGISTER_ENV = ['HITLY_RATE_LIMIT_OAUTH_REGISTER_LIMIT', 'HITLY_RATE_LIMIT_OAUTH_REGISTER_WINDOW_MS'] as const

/** Run `body` on a recording shared limiter with any env overrides cleared, so the family must use its shipped defaults. */
async function throughRealFamily(
  calls: SharedCall[],
  decision: () => RateLimitDecision,
  body: () => Promise<void>,
): Promise<void> {
  const saved: Array<[string, string | undefined]> = OAUTH_REGISTER_ENV.map((key) => [key, process.env[key]])
  for (const key of OAUTH_REGISTER_ENV) delete process.env[key]
  setSharedRateLimiterForTests({
    acquire: async (route, subject, rule) => {
      calls.push({ route, subject, rule })
      return decision()
    },
    async sweepExpired() {
      return 0
    },
  })
  try {
    await body()
  } finally {
    setSharedRateLimiterForTests(null)
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe('oauth register through the real limiter family (#291 M2)', () => {
  const SHIPPED_RULE = { limit: 10, windowMs: 3_600_000 }
  const allow = (): RateLimitDecision => ({ allowed: true, retryAfterMs: 0, count: 1 })

  it('applyRestLimit reaches the shared limiter as oauth-register with the shipped 10/hour rule', async () => {
    const calls: SharedCall[] = []
    await throughRealFamily(calls, allow, async () => {
      const res = await applyRestLimit('oauth-register', 'addr:real-family')
      assert.equal(res, null)
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.route, 'oauth-register')
    assert.equal(calls[0]!.subject, 'addr:real-family')
    assert.deepEqual(calls[0]!.rule, SHIPPED_RULE)
  })

  it('the real wrapper (no injected acquirer) counts through oauth-register and delegates when allowed', async () => {
    const calls: SharedCall[] = []
    let delegateRuns = 0
    const handler = handleMcpRegisterFactory({
      delegate: async () => {
        delegateRuns += 1
        return new Response('{"client_id":"mcpcl_real"}', { status: 201, headers: { 'content-type': 'application/json' } })
      },
    })
    await throughRealFamily(calls, allow, async () => {
      const res = await handler(registerRequest(META, '203.0.113.42'))
      assert.equal(res.status, 201)
    })
    assert.equal(delegateRuns, 1, 'the registrar runs when the real family allows')
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.route, 'oauth-register')
    assert.deepEqual(calls[0]!.rule, SHIPPED_RULE)
    // The subject is the client address, prefixed and hashed, exactly — the
    // family tag inside the pre-hash and the address source may not drift.
    const expected = hashRestSubject(`oauth-register\0${clientAddressRestSubject(new Headers({ 'x-forwarded-for': '203.0.113.42' }))}`)
    assert.equal(calls[0]!.subject, expected)
  })

  it('the real wrapper answers 429 + Retry-After and never runs the registrar when the family denies', async () => {
    const calls: SharedCall[] = []
    let delegateRuns = 0
    const handler = handleMcpRegisterFactory({
      delegate: async () => {
        delegateRuns += 1
        return new Response('{"client_id":"mcpcl_real"}', { status: 201, headers: { 'content-type': 'application/json' } })
      },
    })
    await throughRealFamily(calls, () => ({ allowed: false, retryAfterMs: 3_600_000, count: 11 }), async () => {
      const res = await handler(registerRequest(META, '203.0.113.42'))
      assert.equal(res.status, 429)
      assert.equal(res.headers.get('retry-after'), '3600')
    })
    assert.equal(delegateRuns, 0, 'the registrar must not run when the real family denies')
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.route, 'oauth-register')
  })
})

// ---------------------------------------------------------------------------
// #291 M4: the hosted edition replaces this edition seam with the real
// registrar; the open-source stub must fail CLOSED. A stub that issued a
// client_id (or answered 2xx) would turn every OSS deployment into an open
// MCP registry. This test fails if the stub ever answers 201.
// ---------------------------------------------------------------------------

describe('cloud edition seam: OSS register stub fails closed (#291 M4)', () => {
  it('handleRegisterEndpoint answers 404 unavailable and never issues a client_id', async () => {
    const res = await handleRegisterEndpoint(registerRequest(META, '203.0.113.99'))
    assert.equal(res.ok, false)
    assert.equal(res.status, 404)
    assert.match(res.headers.get('content-type') ?? '', /application\/json/)
    const body = (await res.json()) as Record<string, unknown>
    assert.equal(body.client_id, undefined, 'the OSS stub must never issue a client_id')
    assert.match(String(body.error), /MCP OAuth is not available in the open-source edition/)
  })
})
