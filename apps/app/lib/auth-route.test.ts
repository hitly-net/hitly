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

// --- Return-URL guard (hitly#353, finished by hitly#367) ----------------------
//
// The guard rewrites instead of rejecting: an unsafe redirect value becomes
// /inbox and better-auth still runs (§1). Every occurrence counts — each
// value of repeated query keys, and in POST bodies for both JSON and
// x-www-form-urlencoded, with non-string JSON values unsafe too (§4–5). All
// four redirect fields are policed on every guarded endpoint (§2–3), and the
// endpoint list covers the full better-auth redirect surface (§8).

const SAFE = '/inbox?workspaceId=abc123'

/** The unsafe shapes the original guard pinned (§1). */
const UNSAFE_PINNED = [
  'https://evil.example/landing',
  '//evil.example',
  '/\\evil.example',
  '%2f%2fevil.example',
  'javascript:alert(1)',
]

/** The unsafe forms issue #367 §2 names for the widened endpoint surface. */
const UNSAFE_TRIO = ['https://evil.example/x', '//evil.example', '/..//evil.example']

/** Redirect fields better-auth accepts (§2–3). */
const SOCIAL_FIELDS = ['callbackURL', 'errorCallbackURL', 'newUserCallbackURL']

type GuardedEndpoint = {
  method: 'GET' | 'POST'
  /** path below /api/auth */
  path: string
  /** minimal POST body, used for both the JSON and the form variant */
  body?: Record<string, unknown>
}

const GUARDED: GuardedEndpoint[] = [
  { method: 'POST', path: '/sign-in/social', body: { provider: 'google' } },
  { method: 'GET', path: '/callback/google' },
  { method: 'POST', path: '/callback/google', body: { code: 'c' } },
  { method: 'GET', path: '/magic-link/verify' },
  { method: 'POST', path: '/sign-in/email-otp', body: { otp: '123456' } },
  { method: 'POST', path: '/email-otp/verify-email', body: { otp: '123456' } },
  { method: 'GET', path: '/oauth2/callback/github' },
  { method: 'GET', path: '/verify-email' },
  { method: 'GET', path: '/reset-password/token123' },
  { method: 'POST', path: '/request-password-reset', body: { email: 'a@b.c' } },
  { method: 'POST', path: '/sign-up/email', body: { email: 'a@b.c', password: 'x', name: 'A' } },
  { method: 'POST', path: '/sign-in/email', body: { email: 'a@b.c', password: 'x' } },
  { method: 'POST', path: '/send-verification-email', body: {} },
  { method: 'POST', path: '/change-email', body: { email: 'c@d.e' } },
  { method: 'POST', path: '/link-social', body: { provider: 'google' } },
]

async function runGuarded(request: Request) {
  const { handleAuthRequest } = await loadRoute()
  let forwarded: Request | null = null
  let reached = false
  const response = await handleAuthRequest(request, async (req) => {
    reached = true
    forwarded = req
    return NextResponse.json({ ok: true })
  })
  return { response, reached, forwarded: forwarded as unknown as Request }
}

function fakeHandler(url: string, init?: RequestInit) {
  return new Request(`http://localhost:3001/api/auth${url}`, init)
}

/** Build a request to a guarded endpoint carrying `field`=`value` in one place. */
function guarded(
  ep: GuardedEndpoint,
  field: string,
  value: unknown,
  style: 'query' | 'json' | 'form',
): Request {
  const url = new URL(`http://localhost:3001/api/auth${ep.path}`)
  if (ep.method === 'GET' || style === 'query') {
    url.searchParams.set(field, String(value))
    return new Request(url.toString(), { method: 'GET' })
  }
  if (style === 'json') {
    return new Request(url.toString(), {
      method: ep.method,
      body: JSON.stringify({ ...(ep.body ?? {}), [field]: value }),
      headers: { 'content-type': 'application/json' },
    })
  }
  const form = new URLSearchParams()
  for (const [k, v] of Object.entries(ep.body ?? {})) form.set(k, String(v))
  form.set(field, String(value))
  return new Request(url.toString(), {
    method: ep.method,
    body: form.toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  })
}

/** Read every value of `field` from the forwarded request in the given style. */
async function readField(
  req: Request,
  field: string,
  style: 'query' | 'json' | 'form',
): Promise<string[]> {
  if (style === 'query') return new URL(req.url).searchParams.getAll(field)
  const text = await req.clone().text()
  if (style === 'json') {
    return [(JSON.parse(text) as Record<string, unknown>)[field] as string]
  }
  return new URLSearchParams(text).getAll(field)
}

describe('auth catch-all return-URL guard: rewrite not reject (hitly#367 §1)', () => {
  for (const value of UNSAFE_PINNED) {
    it(`falls back to /inbox on POST /sign-in/social body (${JSON.stringify(value)})`, async () => {
      const { response, reached, forwarded } = await runGuarded(
        fakeHandler('/sign-in/social', {
          method: 'POST',
          body: JSON.stringify({ provider: 'google', callbackURL: value }),
          headers: { 'content-type': 'application/json' },
        }),
      )
      assert.notEqual(response.status, 400, 'an unsafe value must no longer fail the sign-in')
      assert.equal(reached, true, 'better-auth must still run')
      assert.equal(response.status, 200)
      assert.equal((JSON.parse(await forwarded.text()) as Record<string, unknown>).callbackURL, '/inbox')
      // Method, path and content type survive the rewrite.
      assert.equal(forwarded.method, 'POST')
      assert.equal(new URL(forwarded.url).pathname, '/api/auth/sign-in/social')
      assert.match(forwarded.headers.get('content-type') ?? '', /application\/json/)
    })

    it(`falls back to /inbox on GET /callback/google query (${JSON.stringify(value)})`, async () => {
      const { response, reached, forwarded } = await runGuarded(
        fakeHandler(`/callback/google?callbackURL=${encodeURIComponent(value)}`),
      )
      assert.notEqual(response.status, 400)
      assert.equal(reached, true)
      assert.deepEqual(new URL(forwarded.url).searchParams.getAll('callbackURL'), ['/inbox'])
    })
  }

  it('falls back to /inbox on GET /magic-link/verify', async () => {
    const { response, reached, forwarded } = await runGuarded(
      fakeHandler('/magic-link/verify?token=abc&callbackURL=' + encodeURIComponent('https://evil.example/x')),
    )
    assert.notEqual(response.status, 400)
    assert.equal(reached, true)
    assert.deepEqual(new URL(forwarded.url).searchParams.getAll('callbackURL'), ['/inbox'])
    // Other query parameters are preserved.
    assert.equal(new URL(forwarded.url).searchParams.get('token'), 'abc')
  })

  it('falls back to /inbox on POST /sign-in/email-otp', async () => {
    const { response, reached, forwarded } = await runGuarded(
      fakeHandler('/sign-in/email-otp', {
        method: 'POST',
        body: JSON.stringify({ otp: '123456', callbackURL: 'javascript:alert(1)' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.notEqual(response.status, 400)
    assert.equal(reached, true)
    const body = JSON.parse(await forwarded.text()) as Record<string, unknown>
    assert.equal(body.callbackURL, '/inbox')
    assert.equal(body.otp, '123456', 'other body fields are preserved')
  })

  it('lets a same-site callbackURL through on POST /sign-in/social', async () => {
    const { response, reached, forwarded } = await runGuarded(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: SAFE }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.equal(response.status, 200)
    assert.equal((JSON.parse(await forwarded.text()) as Record<string, unknown>).callbackURL, SAFE)
  })

  it('lets a same-site callbackURL through on GET /callback/google, byte-identical', async () => {
    const request = fakeHandler('/callback/google?state=x&callbackURL=' + encodeURIComponent(SAFE))
    const { response, reached, forwarded } = await runGuarded(request)
    assert.equal(reached, true)
    assert.equal(response.status, 200)
    assert.equal(new URL(forwarded.url).search, request.url.slice('http://localhost:3001/api/auth'.length + '/callback/google'.length))
  })

  it('leaves sign-in endpoints without a callbackURL alone', async () => {
    const { response, reached } = await runGuarded(
      fakeHandler('/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.equal(response.status, 200)
  })

  it('polices sign-in/email now that it is a guarded endpoint (hitly#367 §2)', async () => {
    const { response, reached, forwarded } = await runGuarded(
      fakeHandler('/sign-in/email', {
        method: 'POST',
        body: JSON.stringify({ email: 'a@b.c', password: 'x', callbackURL: 'https://evil.example' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.equal(response.status, 200)
    assert.equal((JSON.parse(await forwarded.text()) as Record<string, unknown>).callbackURL, '/inbox')
  })

  it('does not police endpoints outside the redirect surface', async () => {
    const { response, reached, forwarded } = await runGuarded(
      fakeHandler('/get-session?callbackURL=' + encodeURIComponent('https://evil.example/x')),
    )
    assert.equal(reached, true)
    assert.equal(response.status, 200)
    assert.deepEqual(new URL(forwarded.url).searchParams.getAll('callbackURL'), ['https://evil.example/x'])
  })

  it('survives a body that is not a JSON object', async () => {
    const { response, reached } = await runGuarded(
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

describe('auth catch-all return-URL guard: endpoint × field coverage (hitly#367 §2–3, §8)', () => {
  for (const ep of GUARDED) {
    const styles = ep.method === 'GET' ? (['query'] as const) : (['json', 'form'] as const)
    for (const style of styles) {
      for (const value of UNSAFE_TRIO) {
        it(`rewrites an unsafe ${style} callbackURL on ${ep.method} ${ep.path} (${JSON.stringify(value)})`, async () => {
          const { response, reached, forwarded } = await runGuarded(guarded(ep, 'callbackURL', value, style))
          assert.notEqual(response.status, 400)
          assert.equal(reached, true)
          assert.deepEqual(await readField(forwarded, 'callbackURL', style), ['/inbox'])
        })
      }
      it(`passes a safe ${style} callbackURL through on ${ep.method} ${ep.path}`, async () => {
        const { reached, forwarded } = await runGuarded(guarded(ep, 'callbackURL', SAFE, style))
        assert.equal(reached, true)
        assert.deepEqual(await readField(forwarded, 'callbackURL', style), [SAFE])
      })
    }
  }

  // §3: errorCallbackURL and newUserCallbackURL were never checked; they now
  // get the same rule on the social/callback/link surface, in query and body.
  const fieldEntries: Array<{ ep: GuardedEndpoint; style: 'query' | 'json' }> = [
    { ep: { method: 'POST', path: '/sign-in/social', body: { provider: 'google' } }, style: 'json' },
    { ep: { method: 'GET', path: '/callback/google' }, style: 'query' },
    { ep: { method: 'POST', path: '/callback/google', body: { code: 'c' } }, style: 'json' },
    { ep: { method: 'POST', path: '/link-social', body: { provider: 'google' } }, style: 'json' },
  ]
  for (const { ep, style } of fieldEntries) {
    for (const field of SOCIAL_FIELDS) {
      it(`rewrites an unsafe ${field} on ${ep.method} ${ep.path} (${style})`, async () => {
        const { reached, forwarded } = await runGuarded(guarded(ep, field, 'https://evil.example/x', style))
        assert.equal(reached, true)
        assert.deepEqual(await readField(forwarded, field, style), ['/inbox'])
      })
      it(`passes a safe ${field} through on ${ep.method} ${ep.path} (${style})`, async () => {
        const { reached, forwarded } = await runGuarded(guarded(ep, field, SAFE, style))
        assert.equal(reached, true)
        assert.deepEqual(await readField(forwarded, field, style), [SAFE])
      })
    }
  }

  // redirectTo is only meaningful on /request-password-reset; it is policed there.
  it('rewrites an unsafe redirectTo on POST /request-password-reset', async () => {
    const ep: GuardedEndpoint = { method: 'POST', path: '/request-password-reset', body: { email: 'a@b.c' } }
    const { reached, forwarded } = await runGuarded(guarded(ep, 'redirectTo', '//evil.example', 'json'))
    assert.equal(reached, true)
    assert.equal((JSON.parse(await forwarded.text()) as Record<string, unknown>).redirectTo, '/inbox')
  })
  it('passes a safe redirectTo through on POST /request-password-reset', async () => {
    const ep: GuardedEndpoint = { method: 'POST', path: '/request-password-reset', body: { email: 'a@b.c' } }
    const { reached, forwarded } = await runGuarded(guarded(ep, 'redirectTo', SAFE, 'json'))
    assert.equal(reached, true)
    assert.equal((JSON.parse(await forwarded.text()) as Record<string, unknown>).redirectTo, SAFE)
  })
})

describe('auth catch-all return-URL guard: query and body precedence (hitly#367 §4)', () => {
  const social: GuardedEndpoint = { method: 'POST', path: '/sign-in/social', body: { provider: 'google' } }

  it('rewrites an unsafe body value even when the query carries a safe value', async () => {
    const url = `http://localhost:3001/api/auth/sign-in/social?callbackURL=${encodeURIComponent(SAFE)}`
    const { reached, forwarded } = await runGuarded(
      new Request(url, {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: '//evil.example' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.deepEqual(new URL(forwarded.url).searchParams.getAll('callbackURL'), [SAFE], 'safe query untouched')
    assert.equal((JSON.parse(await forwarded.text()) as Record<string, unknown>).callbackURL, '/inbox')
  })

  it('rewrites an unsafe query value even when the body carries a safe value', async () => {
    const url = 'http://localhost:3001/api/auth/sign-in/social?callbackURL=' + encodeURIComponent('//evil.example')
    const { reached, forwarded } = await runGuarded(
      new Request(url, {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: SAFE }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.deepEqual(new URL(forwarded.url).searchParams.getAll('callbackURL'), ['/inbox'])
    assert.equal((JSON.parse(await forwarded.text()) as Record<string, unknown>).callbackURL, SAFE, 'safe body untouched')
  })

  it('rewrites an unsafe query value when the body carries no callbackURL field', async () => {
    const url = 'http://localhost:3001/api/auth/sign-in/social?callbackURL=' + encodeURIComponent('https://evil.example/x')
    const { reached, forwarded } = await runGuarded(
      new Request(url, {
        method: 'POST',
        body: JSON.stringify({ provider: 'google' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    assert.deepEqual(new URL(forwarded.url).searchParams.getAll('callbackURL'), ['/inbox'])
    const body = JSON.parse(await forwarded.text()) as Record<string, unknown>
    assert.ok(!('callbackURL' in body), 'the body is not given a spurious field')
    assert.equal(body.provider, 'google')
  })
})

describe('auth catch-all return-URL guard: repeated keys, forms, non-strings (hitly#367 §5)', () => {
  async function queryWith(...values: string[]) {
    const params = new URLSearchParams()
    for (const v of values) params.append('callbackURL', v)
    return runGuarded(new Request(`http://localhost:3001/api/auth/callback/google?${params.toString()}`))
  }

  it('rewrites every value of a repeated query key (unsafe last)', async () => {
    const { reached, forwarded } = await queryWith('/inbox', '//evil.example')
    assert.equal(reached, true)
    assert.deepEqual(new URL(forwarded.url).searchParams.getAll('callbackURL'), ['/inbox', '/inbox'])
  })

  it('rewrites every value of a repeated query key (unsafe first)', async () => {
    const { reached, forwarded } = await queryWith('//evil.example', '/inbox')
    assert.equal(reached, true)
    assert.deepEqual(new URL(forwarded.url).searchParams.getAll('callbackURL'), ['/inbox', '/inbox'])
  })

  async function formWith(...values: string[]) {
    const form = new URLSearchParams()
    for (const v of values) form.append('callbackURL', v)
    return runGuarded(
      new Request('http://localhost:3001/api/auth/sign-in/social', {
        method: 'POST',
        body: form.toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
    )
  }

  it('rewrites an unsafe form-urlencoded value', async () => {
    const { reached, forwarded } = await formWith('https://evil.example/x')
    assert.equal(reached, true)
    assert.deepEqual(new URLSearchParams(await forwarded.text()).getAll('callbackURL'), ['/inbox'])
  })

  it('passes a safe form-urlencoded value through', async () => {
    const { reached, forwarded } = await formWith(SAFE)
    assert.equal(reached, true)
    assert.deepEqual(new URLSearchParams(await forwarded.text()).getAll('callbackURL'), [SAFE])
  })

  it('rewrites every value of a repeated form key (unsafe last)', async () => {
    const { reached, forwarded } = await formWith('/inbox', '//evil.example')
    assert.equal(reached, true)
    assert.deepEqual(new URLSearchParams(await forwarded.text()).getAll('callbackURL'), ['/inbox', '/inbox'])
  })

  it('rewrites every value of a repeated form key (unsafe first)', async () => {
    const { reached, forwarded } = await formWith('//evil.example', '/inbox')
    assert.equal(reached, true)
    assert.deepEqual(new URLSearchParams(await forwarded.text()).getAll('callbackURL'), ['/inbox', '/inbox'])
  })

  const nonStrings: Array<[string, unknown]> = [
    ['array', ['//evil.example']],
    ['object', { target: '//evil.example' }],
    ['number', 42],
    ['null', null],
  ]
  for (const [name, value] of nonStrings) {
    it(`treats a JSON ${name} callbackURL as unsafe`, async () => {
      const { reached, forwarded } = await runGuarded(
        new Request('http://localhost:3001/api/auth/sign-in/social', {
          method: 'POST',
          body: JSON.stringify({ provider: 'google', callbackURL: value }),
          headers: { 'content-type': 'application/json' },
        }),
      )
      assert.equal(reached, true)
      assert.equal((JSON.parse(await forwarded.text()) as Record<string, unknown>).callbackURL, '/inbox')
    })
  }

  it('leaves the body readable after the guard', async () => {
    const { reached, forwarded } = await runGuarded(
      new Request('http://localhost:3001/api/auth/sign-in/social', {
        method: 'POST',
        body: JSON.stringify({ provider: 'google', callbackURL: '//evil.example' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(reached, true)
    const text = await forwarded.text()
    const parsed = JSON.parse(text) as Record<string, unknown>
    assert.equal(parsed.provider, 'google')
    assert.equal(parsed.callbackURL, '/inbox')
  })
})
