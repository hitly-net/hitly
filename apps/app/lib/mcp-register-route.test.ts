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
import type { RateLimitDecision } from './rate-limit'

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
