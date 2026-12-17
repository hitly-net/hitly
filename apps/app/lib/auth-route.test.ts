import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextResponse } from 'next/server'

// The 503 case below needs a process with no auth instance. Each test file
// runs in its own process, so clearing DATABASE_URL here (before the route
// module is loaded) keeps these tests independent of the runner's database.
delete process.env.DATABASE_URL

async function loadRoute() {
  return import('../app/api/auth/[...all]/route')
}

/**
 * Auth catch-all path handling: unknown auth paths must resolve to a JSON
 * 404, never a 500. handleAuthRequest normalises the auth handler's replies;
 * better-auth itself answers unmatched paths with a bare 404.
 */

function request() {
  return new Request('http://localhost:3001/api/auth/unknown-path', { method: 'POST' })
}

describe('auth catch-all 429 handling', () => {
  it('mirrors the shared-database limiter X-Retry-After into the standard Retry-After header', async () => {
    const { handleAuthRequest } = await loadRoute()
    const limited = new Response(JSON.stringify({ message: 'Too many requests. Please try again later.' }), {
      status: 429,
      headers: { 'X-Retry-After': '42' },
    })
    const response = await handleAuthRequest(
      new Request('http://localhost:3001/api/auth/sign-in/email', { method: 'POST' }),
      async () => limited,
    )
    assert.equal(response.status, 429)
    assert.equal(response.headers.get('retry-after'), '42', 'clients see the standard header')
    // An answer without the limiter header is passed through untouched.
    const plain = new Response('{}', { status: 429 })
    const passthrough = await handleAuthRequest(
      new Request('http://localhost:3001/api/auth/sign-in/email', { method: 'POST' }),
      async () => plain,
    )
    assert.equal(passthrough.headers.get('retry-after'), null)
  })
})

describe('auth catch-all 404 handling', () => {
  it('applies withNativeAuthOrigin before calling the auth handler', async () => {
    const { handleAuthRequest } = await loadRoute()
    let seen: Request | null = null
    const capture = async (req: Request) => {
      seen = req
      return NextResponse.json({ ok: true })
    }
    // No Origin header: the wrapper must supply the app origin.
    await handleAuthRequest(new Request('http://localhost:3001/api/auth/get-session', { method: 'GET' }), capture)
    assert.ok(seen, 'the handler must be called')
    assert.equal((seen as Request).headers.get('origin'), 'http://localhost:3001')

    // An existing Origin header is passed through unchanged.
    seen = null
    await handleAuthRequest(
      new Request('http://localhost:3001/api/auth/get-session', {
        method: 'GET',
        headers: { origin: 'https://app.example.com' },
      }),
      capture,
    )
    assert.equal((seen as Request | null)?.headers.get('origin'), 'https://app.example.com')
  })

  it('turns better-auth bare 404 replies into a JSON 404', async () => {
    const { handleAuthRequest } = await loadRoute()
    const bare404 = async () => new Response(null, { status: 404, statusText: 'Not Found' })
    const response = await handleAuthRequest(request(), bare404)
    assert.equal(response.status, 404)
    assert.deepEqual(await response.json(), { error: 'Not found' })
  })

  it('maps a missing (non-Response) result to a JSON 404', async () => {
    const { handleAuthRequest } = await loadRoute()
    const noResponse = async () => undefined as unknown as Response
    const response = await handleAuthRequest(request(), noResponse)
    assert.equal(response.status, 404)
    assert.match(response.headers.get('content-type') ?? '', /application\/json/)
    assert.deepEqual(await response.json(), { error: 'Not found' })
  })

  it('passes real handler responses through untouched', async () => {
    const { handleAuthRequest } = await loadRoute()
    const ok = NextResponse.json({ ok: true })
    const response = await handleAuthRequest(request(), async () => ok)
    assert.equal(response.status, 200)
    assert.equal(response, ok)
  })

  it('reports 503 (database not configured) rather than 500 when no auth instance exists', async () => {
    // DATABASE_URL is cleared above, so the module auth instance is null;
    // an unconfigured surface is a clean 503, not a crash.
    const { GET } = await loadRoute()
    const response = await GET(request())
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'Database not configured' })
  })
})

// --- callbackURL guard (hitly#353) -------------------------------------------

function fakeHandler(url: string, init?: RequestInit) {
  return new Request(`http://localhost:3001/api/auth${url}`, init)
}

async function run(request: Request) {
  const { handleAuthRequest } = await loadRoute()
  let reached = false
  const response = await handleAuthRequest(request, async () => {
    reached = true
    return NextResponse.json({ ok: true })
  })
  return { response, reached }
}

describe('auth catch-all callbackURL guard (hitly#353)', () => {
  const unsafe = [
    'https://evil.example/landing',
    '//evil.example',
    '/\\evil.example',
    '%2f%2fevil.example',
    'javascript:alert(1)',
  ]

  for (const value of unsafe) {
    it(`rejects an unsafe callbackURL on POST /sign-in/social (${JSON.stringify(value)})`, async () => {
      const { response, reached } = await run(
        fakeHandler('/sign-in/social', {
          method: 'POST',
          body: JSON.stringify({ provider: 'google', callbackURL: value }),
          headers: { 'content-type': 'application/json' },
        }),
      )
      assert.equal(response.status, 400)
      assert.deepEqual(await response.json(), { error: 'INVALID_CALLBACK_URL' })
      assert.equal(reached, false, 'better-auth must not run for an unsafe callbackURL')
    })

    it(`rejects an unsafe callbackURL on GET /callback/google (${JSON.stringify(value)})`, async () => {
      const { response, reached } = await run(
        fakeHandler(`/callback/google?callbackURL=${encodeURIComponent(value)}`),
      )
      assert.equal(response.status, 400)
      assert.equal(reached, false)
    })
  }

  it('rejects an unsafe callbackURL on GET /magic-link/verify', async () => {
    const { response, reached } = await run(
      fakeHandler('/magic-link/verify?token=abc&callbackURL=' + encodeURIComponent('https://evil.example/x')),
    )
    assert.equal(response.status, 400)
    assert.equal(reached, false)
  })

  it('rejects an unsafe callbackURL on POST /sign-in/email-otp', async () => {
    const { response, reached } = await run(
      fakeHandler('/sign-in/email-otp', {
        method: 'POST',
        body: JSON.stringify({ otp: '123456', callbackURL: 'javascript:alert(1)' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(response.status, 400)
    assert.equal(reached, false)
  })

  it('lets a same-site callbackURL through on POST /sign-in/social', async () => {
    const { response, reached } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: '/inbox?workspaceId=abc123' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.equal(response.status, 200)
  })

  it('lets a same-site callbackURL through on GET /callback/google', async () => {
    const { response, reached } = await run(
      fakeHandler('/callback/google?state=x&callbackURL=' + encodeURIComponent('/inbox?workspaceId=abc123')),
    )
    assert.equal(reached, true)
    assert.equal(response.status, 200)
  })

  it('leaves sign-in endpoints without a callbackURL alone', async () => {
    const { response, reached } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.equal(response.status, 200)
  })

  it('does not police endpoints outside the sign-in callback surface', async () => {
    // sign-in/email never redirects on its own; the client decides where to
    // go, so a stray callbackURL here is not a server-side redirect risk.
    const { response, reached } = await run(
      fakeHandler('/sign-in/email', {
        method: 'POST',
        body: JSON.stringify({ email: 'a@b.c', password: 'x', callbackURL: 'https://evil.example' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.equal(response.status, 200)
  })

  it('survives a body that is not a JSON object', async () => {
    const { response, reached } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: '"just a string"',
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.equal(response.status, 200)
  })
})
