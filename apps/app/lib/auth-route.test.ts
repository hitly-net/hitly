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

// --- redirect-field guard (hitly#353 / hitly#367) ----------------------------

function fakeHandler(url: string, init?: RequestInit) {
  return new Request(`http://localhost:3001/api/auth${url}`, init)
}

async function run(request: Request) {
  const { handleAuthRequest } = await loadRoute()
  let seen: Request | null = null
  const response = await handleAuthRequest(request, async (req) => {
    seen = req
    return NextResponse.json({ ok: true })
  })
  return { response, seen }
}

function requireSeen(seen: Request | null): Request {
  if (!seen) throw new assert.AssertionError({ message: 'handler must receive the request' })
  return seen
}

async function forwardedJson(seen: Request | null): Promise<Record<string, unknown>> {
  return (await requireSeen(seen).clone().json()) as Record<string, unknown>
}

async function forwardedForm(seen: Request | null): Promise<URLSearchParams> {
  return new URLSearchParams(await requireSeen(seen).clone().text())
}

function forwardedQuery(seen: Request | null): URLSearchParams {
  return new URL(requireSeen(seen).url).searchParams
}

const UNSAFE_VALUES = [
  'https://evil.example/x',
  '//evil.example',
  '/\\evil.example',
  'javascript:alert(1)',
  '/..//evil.example',
]

const SAFE_VALUE = '/inbox?workspaceId=abc123'

/** Entry points from #360 plus the eight added in #367 §2 / §8. */
const JSON_BODY_ENTRIES: Array<{ method: 'GET' | 'POST'; path: string; label: string }> = [
  { method: 'POST', path: '/sign-in/social', label: 'POST /sign-in/social' },
  { method: 'GET', path: '/callback/google', label: 'GET /callback/google' },
  { method: 'POST', path: '/callback/google', label: 'POST /callback/google' },
  { method: 'GET', path: '/magic-link/verify', label: 'GET /magic-link/verify' },
  { method: 'POST', path: '/sign-in/email-otp', label: 'POST /sign-in/email-otp' },
  { method: 'POST', path: '/email-otp/verify-email', label: 'POST /email-otp/verify-email' },
  { method: 'GET', path: '/oauth2/callback/google', label: 'GET /oauth2/callback/google' },
  { method: 'GET', path: '/verify-email', label: 'GET /verify-email' },
  { method: 'GET', path: '/reset-password/tok', label: 'GET /reset-password/:token' },
  { method: 'POST', path: '/request-password-reset', label: 'POST /request-password-reset' },
  { method: 'POST', path: '/sign-up/email', label: 'POST /sign-up/email' },
  { method: 'POST', path: '/sign-in/email', label: 'POST /sign-in/email' },
  { method: 'POST', path: '/send-verification-email', label: 'POST /send-verification-email' },
  { method: 'POST', path: '/change-email', label: 'POST /change-email' },
  { method: 'POST', path: '/link-social', label: 'POST /link-social' },
]

describe('auth catch-all redirect guard (hitly#367)', () => {
  for (const entry of JSON_BODY_ENTRIES) {
    for (const value of UNSAFE_VALUES) {
      it(`rewrites unsafe callbackURL to /inbox on ${entry.label} (${JSON.stringify(value)})`, async () => {
        const init: RequestInit =
          entry.method === 'POST'
            ? {
                method: 'POST',
                body: JSON.stringify({ callbackURL: value, provider: 'google' }),
                headers: { 'content-type': 'application/json' },
              }
            : { method: 'GET' }
        const url =
          entry.method === 'GET'
            ? `${entry.path}?callbackURL=${encodeURIComponent(value)}`
            : entry.path
        const { response, seen } = await run(fakeHandler(url, init))
        assert.notEqual(response.status, 400, 'unsafe values fall back to /inbox, not 400')
        assert.equal(response.status, 200)
        assert.ok(seen, 'handler must run')
        if (entry.method === 'GET') {
          assert.equal(forwardedQuery(seen).get('callbackURL'), '/inbox')
        } else {
          assert.equal((await forwardedJson(seen)).callbackURL, '/inbox')
        }
      })
    }

    it(`lets a safe callbackURL through on ${entry.label}`, async () => {
      const init: RequestInit =
        entry.method === 'POST'
          ? {
              method: 'POST',
              body: JSON.stringify({ callbackURL: SAFE_VALUE, provider: 'google' }),
              headers: { 'content-type': 'application/json' },
            }
          : { method: 'GET' }
      const url =
        entry.method === 'GET'
          ? `${entry.path}?callbackURL=${encodeURIComponent(SAFE_VALUE)}`
          : entry.path
      const { response, seen } = await run(fakeHandler(url, init))
      assert.equal(response.status, 200)
      if (entry.method === 'GET') {
        assert.equal(forwardedQuery(seen).get('callbackURL'), SAFE_VALUE)
      } else {
        assert.equal((await forwardedJson(seen)).callbackURL, SAFE_VALUE)
      }
    })
  }

  // §3: errorCallbackURL and newUserCallbackURL
  for (const field of ['errorCallbackURL', 'newUserCallbackURL'] as const) {
    it(`rewrites an unsafe ${field} on POST /sign-in/social`, async () => {
      const { response, seen } = await run(
        fakeHandler('/sign-in/social', {
          method: 'POST',
          body: JSON.stringify({ provider: 'google', [field]: '//evil.example' }),
          headers: { 'content-type': 'application/json' },
        }),
      )
      assert.notEqual(response.status, 400)
      assert.equal((await forwardedJson(seen))[field], '/inbox')
    })

    it(`lets a safe ${field} through on POST /sign-in/social`, async () => {
      const { seen } = await run(
        fakeHandler('/sign-in/social', {
          method: 'POST',
          body: JSON.stringify({ provider: 'google', [field]: SAFE_VALUE }),
          headers: { 'content-type': 'application/json' },
        }),
      )
      assert.equal((await forwardedJson(seen))[field], SAFE_VALUE)
    })

    it(`rewrites an unsafe ${field} on GET /callback/google`, async () => {
      const { seen } = await run(
        fakeHandler(`/callback/google?${field}=${encodeURIComponent('https://evil.example/x')}`),
      )
      assert.equal(forwardedQuery(seen).get(field), '/inbox')
    })

    it(`rewrites an unsafe ${field} on POST /link-social`, async () => {
      const { seen } = await run(
        fakeHandler('/link-social', {
          method: 'POST',
          body: JSON.stringify({ provider: 'google', [field]: '/..//evil.example' }),
          headers: { 'content-type': 'application/json' },
        }),
      )
      assert.equal((await forwardedJson(seen))[field], '/inbox')
    })

    // Remaining callback entries that also accept these fields (SHOULD-1).
    it(`rewrites an unsafe ${field} on GET /magic-link/verify`, async () => {
      const { seen } = await run(
        fakeHandler(`/magic-link/verify?token=abc&${field}=${encodeURIComponent('//evil.example')}`),
      )
      assert.equal(forwardedQuery(seen).get(field), '/inbox')
    })

    it(`rewrites an unsafe ${field} on POST /callback/google`, async () => {
      const { seen } = await run(
        fakeHandler('/callback/google', {
          method: 'POST',
          body: JSON.stringify({ [field]: 'https://evil.example/x' }),
          headers: { 'content-type': 'application/json' },
        }),
      )
      assert.equal((await forwardedJson(seen))[field], '/inbox')
    })

    it(`rewrites an unsafe ${field} on GET /verify-email`, async () => {
      const { seen } = await run(
        fakeHandler(`/verify-email?token=abc&${field}=${encodeURIComponent('/..//evil.example')}`),
      )
      assert.equal(forwardedQuery(seen).get(field), '/inbox')
    })
  }

  // §2: redirectTo on password-reset request
  it('rewrites an unsafe redirectTo on POST /request-password-reset', async () => {
    const { response, seen } = await run(
      fakeHandler('/request-password-reset', {
        method: 'POST',
        body: JSON.stringify({ email: 'a@b.c', redirectTo: 'https://evil.example/x' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.notEqual(response.status, 400)
    assert.equal((await forwardedJson(seen)).redirectTo, '/inbox')
  })

  it('lets a safe redirectTo through on POST /request-password-reset', async () => {
    const { seen } = await run(
      fakeHandler('/request-password-reset', {
        method: 'POST',
        body: JSON.stringify({ email: 'a@b.c', redirectTo: SAFE_VALUE }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal((await forwardedJson(seen)).redirectTo, SAFE_VALUE)
  })

  // §4: query + body precedence — every occurrence is checked
  it('rewrites an unsafe body callbackURL even when the query value is safe', async () => {
    const { seen } = await run(
      fakeHandler('/sign-in/social?callbackURL=' + encodeURIComponent(SAFE_VALUE), {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: '//evil.example' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(forwardedQuery(seen).get('callbackURL'), SAFE_VALUE)
    assert.equal((await forwardedJson(seen)).callbackURL, '/inbox')
  })

  it('rewrites an unsafe query callbackURL even when the body value is safe', async () => {
    const { seen } = await run(
      fakeHandler('/sign-in/social?callbackURL=' + encodeURIComponent('//evil.example'), {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: SAFE_VALUE }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(forwardedQuery(seen).get('callbackURL'), '/inbox')
    assert.equal((await forwardedJson(seen)).callbackURL, SAFE_VALUE)
  })

  it('rewrites an unsafe query callbackURL when the body omits the field', async () => {
    const { seen } = await run(
      fakeHandler('/sign-in/social?callbackURL=' + encodeURIComponent('https://evil.example/x'), {
        method: 'POST',
        body: JSON.stringify({ provider: 'google' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(forwardedQuery(seen).get('callbackURL'), '/inbox')
    assert.equal((await forwardedJson(seen)).callbackURL, undefined)
  })

  // §5: form-urlencoded bodies and repeated keys
  it('rewrites an unsafe form-urlencoded callbackURL', async () => {
    const { response, seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: 'provider=google&callbackURL=' + encodeURIComponent('//evil.example'),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
    )
    assert.notEqual(response.status, 400)
    const form = await forwardedForm(seen)
    assert.equal(form.get('callbackURL'), '/inbox')
    assert.equal(form.get('provider'), 'google')
  })

  it('lets a safe form-urlencoded callbackURL through', async () => {
    const { seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: 'provider=google&callbackURL=' + encodeURIComponent(SAFE_VALUE),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
    )
    assert.equal((await forwardedForm(seen)).get('callbackURL'), SAFE_VALUE)
  })

  it('rewrites a repeated query callbackURL when the unsafe value is last', async () => {
    const { seen } = await run(
      fakeHandler(
        `/callback/google?callbackURL=${encodeURIComponent(SAFE_VALUE)}&callbackURL=${encodeURIComponent('//evil.example')}`,
      ),
    )
    assert.deepEqual(forwardedQuery(seen).getAll('callbackURL'), [SAFE_VALUE, '/inbox'])
  })

  it('rewrites a repeated query callbackURL when the unsafe value is first', async () => {
    const { seen } = await run(
      fakeHandler(
        `/callback/google?callbackURL=${encodeURIComponent('https://evil.example/x')}&callbackURL=${encodeURIComponent(SAFE_VALUE)}`,
      ),
    )
    assert.deepEqual(forwardedQuery(seen).getAll('callbackURL'), ['/inbox', SAFE_VALUE])
  })

  it('rewrites a repeated form callbackURL when the unsafe value is last', async () => {
    const { seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body:
          'callbackURL=' +
          encodeURIComponent(SAFE_VALUE) +
          '&callbackURL=' +
          encodeURIComponent('//evil.example'),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
    )
    assert.deepEqual((await forwardedForm(seen)).getAll('callbackURL'), [SAFE_VALUE, '/inbox'])
  })

  it('rewrites a repeated form callbackURL when the unsafe value is first', async () => {
    const { seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body:
          'callbackURL=' +
          encodeURIComponent('//evil.example') +
          '&callbackURL=' +
          encodeURIComponent(SAFE_VALUE),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
    )
    assert.deepEqual((await forwardedForm(seen)).getAll('callbackURL'), ['/inbox', SAFE_VALUE])
  })

  // Content-Type parser must match better-call (case + parameters) — MUST-1.
  it('rewrites under Content-Type Application/JSON (case-insensitive)', async () => {
    const { response, seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: '//evil.example' }),
        headers: { 'content-type': 'Application/JSON' },
      }),
    )
    assert.notEqual(response.status, 400)
    assert.equal((await forwardedJson(seen)).callbackURL, '/inbox')
  })

  it('rewrites under Content-Type APPLICATION/X-WWW-FORM-URLENCODED', async () => {
    const { response, seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: 'provider=google&callbackURL=' + encodeURIComponent('//evil.example'),
        headers: { 'content-type': 'APPLICATION/X-WWW-FORM-URLENCODED' },
      }),
    )
    assert.notEqual(response.status, 400)
    assert.equal((await forwardedForm(seen)).get('callbackURL'), '/inbox')
  })

  it('rewrites under Content-Type application/json; charset=utf-8', async () => {
    const { seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: 'https://evil.example/x' }),
        headers: { 'content-type': 'application/json; charset=utf-8' },
      }),
    )
    assert.equal((await forwardedJson(seen)).callbackURL, '/inbox')
  })

  it('treats form media type before a smuggled application/json parameter', async () => {
    const { response, seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: 'provider=google&callbackURL=' + encodeURIComponent('//evil.example'),
        headers: { 'content-type': 'application/x-www-form-urlencoded; x=application/json' },
      }),
    )
    assert.notEqual(response.status, 400)
    assert.equal((await forwardedForm(seen)).get('callbackURL'), '/inbox')
  })

  it('rewrites under Content-Type application/jsonx (better-call JSON prefix)', async () => {
    const { response, seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: '//evil.example' }),
        headers: { 'content-type': 'application/jsonx' },
      }),
    )
    assert.notEqual(response.status, 400)
    assert.equal((await forwardedJson(seen)).callbackURL, '/inbox')
  })

  it('rewrites under Content-Type application/x-www-form-urlencodedx (better-call form includes)', async () => {
    const { response, seen } = await run(
      fakeHandler('/sign-in/email', {
        method: 'POST',
        body: 'email=a%40b.c&password=x&callbackURL=' + encodeURIComponent('//evil.example'),
        headers: { 'content-type': 'application/x-www-form-urlencodedx' },
      }),
    )
    assert.notEqual(response.status, 400)
    assert.equal((await forwardedForm(seen)).get('callbackURL'), '/inbox')
  })

  it('treats a non-string JSON callbackURL as unsafe', async () => {
    const { seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: ['//evil.example'] }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal((await forwardedJson(seen)).callbackURL, '/inbox')
  })

  it('leaves endpoints without a callback field alone', async () => {
    const { response, seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(response.status, 200)
    assert.equal((await forwardedJson(seen)).callbackURL, undefined)
  })

  it('does not police endpoints outside the redirect surface', async () => {
    const { response, seen } = await run(
      fakeHandler('/update-user', {
        method: 'POST',
        body: JSON.stringify({ name: 'x', callbackURL: 'https://evil.example' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(response.status, 200)
    assert.equal((await forwardedJson(seen)).callbackURL, 'https://evil.example')
  })

  it('survives a body that is not a JSON object', async () => {
    const { response, seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: '"just a string"',
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(response.status, 200)
    assert.equal(await requireSeen(seen).clone().text(), '"just a string"')
  })

  it('keeps method, content-type and other body fields when rewriting', async () => {
    const { seen } = await run(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: '//evil.example', scopes: ['email'] }),
        headers: { 'content-type': 'application/json', 'x-custom': '1' },
      }),
    )
    const forwarded = requireSeen(seen)
    assert.equal(forwarded.method, 'POST')
    assert.equal(forwarded.headers.get('content-type'), 'application/json')
    assert.equal(forwarded.headers.get('x-custom'), '1')
    const body = await forwardedJson(forwarded)
    assert.equal(body.provider, 'google')
    assert.deepEqual(body.scopes, ['email'])
    assert.equal(body.callbackURL, '/inbox')
  })
})
