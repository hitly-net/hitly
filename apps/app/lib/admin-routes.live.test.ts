import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

/**
 * LIVE tests for the staff-area route wrappers.
 *
 * The wrappers own only Next.js specifics — the caller's identity and the
 * same request policy as sign-out — while every decision belongs to the
 * `@hitly/cloud` slots. In this edition those slots answer 404, which is what
 * these tests prove end to end: the public app exposes no staff surface, and a
 * mutating request from a page the app does not recognise is rejected before
 * any session work happens.
 *
 * DATABASE_URL is cleared before any module is loaded, so the session lookup
 * resolves to "no caller" regardless of whether the runner has a database.
 */
delete process.env.DATABASE_URL

const BASE = 'http://localhost:3001'

function requestTo(
  path: string,
  method: string,
  options: { origin?: string | null; contentType?: string | null; body?: string | null } = {},
): NextRequest {
  const headers: Record<string, string> = {}
  if (options.origin !== null) headers['origin'] = options.origin ?? BASE
  if (options.contentType !== null) headers['content-type'] = options.contentType ?? 'application/json'
  const body = method === 'GET' ? undefined : options.body === null ? undefined : (options.body ?? '{}')
  return new NextRequest(`${BASE}${path}`, { method, headers, body })
}

async function notFound(response: Response, label: string) {
  assert.equal(response.status, 404, `${label} must be 404`)
  assert.deepEqual(await response.json(), { error: 'not_found' }, `${label} body`)
}

describe('admin API wrappers', () => {
  it('rejects cross-origin mutating requests before any session work', async () => {
    const { POST: grant } = await import('../app/api/v1/admin/staff-roles/route')
    const { DELETE: revoke } = await import('../app/api/v1/admin/staff-roles/[userId]/route')
    const { POST: reauth } = await import('../app/api/v1/admin/reauth/route')
    const params = { params: Promise.resolve({ userId: 'user_1' }) }
    const mutations: Array<[string, (request: NextRequest) => Promise<Response>]> = [
      ['staff grant', (request) => grant(request)],
      ['staff revoke', (request) => revoke(request, params)],
      ['reauth', (request) => reauth(request)],
    ]
    for (const [name, call] of mutations) {
      const foreign = await call(requestTo('/api/v1/admin/x', 'POST', { origin: 'https://evil.example' }))
      assert.equal(foreign.status, 403, `${name} cross-origin must be 403`)
      // A form post from a hostile page carries no Origin the app recognises;
      // a missing one is treated the same as a foreign one.
      const missing = await call(requestTo('/api/v1/admin/x', 'POST', { origin: null }))
      assert.equal(missing.status, 403, `${name} without an Origin must fail closed`)
      const malformed = await call(requestTo('/api/v1/admin/x', 'POST', { origin: 'not-a-url' }))
      assert.equal(malformed.status, 403, `${name} with a malformed Origin must be 403`)
    }
  })

  it('requires a JSON body where one is expected, and not where there is none', async () => {
    const { POST: grant } = await import('../app/api/v1/admin/staff-roles/route')
    const { DELETE: revoke } = await import('../app/api/v1/admin/staff-roles/[userId]/route')
    const { POST: reauth } = await import('../app/api/v1/admin/reauth/route')
    const params = { params: Promise.resolve({ userId: 'user_1' }) }
    for (const [name, call] of [
      ['staff grant', (request: NextRequest) => grant(request)],
      ['reauth', (request: NextRequest) => reauth(request)],
    ] as const) {
      const formEncoded = await call(requestTo('/api/v1/admin/x', 'POST', { contentType: 'text/plain' }))
      assert.equal(formEncoded.status, 415, `${name} non-JSON must be 415`)
      await notFound(await call(requestTo('/api/v1/admin/x', 'POST')), `${name} (this edition)`)
    }
    // Revoke targets the path parameter and carries its ticket as a header,
    // so the plain shape of the call is a DELETE with no body at all.
    await notFound(
      await revoke(requestTo('/api/v1/admin/staff-roles/user_1', 'DELETE', { contentType: null, body: null }), params),
      'bodyless staff revoke (this edition)',
    )
  })

  it('answers reads with 404 in this edition', async () => {
    const { GET: staff } = await import('../app/api/v1/admin/staff-roles/route')
    const { GET: audit } = await import('../app/api/v1/admin/audit/route')
    await notFound(await staff(), 'staff list')
    await notFound(await audit(requestTo('/api/v1/admin/audit', 'GET')), 'audit list')
  })
})

describe('staff user-ops API wrappers', () => {
  // Suspend, unsuspend and delete-by-id are hosted-only too: in this edition
  // the slots answer 404 like an unknown path, and the wrappers still refuse
  // a cross-origin or non-JSON mutation before any session work happens.
  const userOpsPaths = {
    suspend: '/api/v1/admin/users/user_1/suspend',
    unsuspend: '/api/v1/admin/users/user_1/unsuspend',
    delete: '/api/v1/admin/users/user_1/delete',
  }

  async function userOpsCalls() {
    const { POST: suspend } = await import('../app/api/v1/admin/users/[userId]/suspend/route')
    const { POST: unsuspend } = await import('../app/api/v1/admin/users/[userId]/unsuspend/route')
    const { POST: remove } = await import('../app/api/v1/admin/users/[userId]/delete/route')
    const params = { params: Promise.resolve({ userId: 'user_1' }) }
    return [
      ['user suspend', userOpsPaths.suspend, (request: NextRequest) => suspend(request, params)] as const,
      ['user unsuspend', userOpsPaths.unsuspend, (request: NextRequest) => unsuspend(request, params)] as const,
      ['user delete', userOpsPaths.delete, (request: NextRequest) => remove(request, params)] as const,
    ]
  }

  it('rejects cross-origin mutating requests before any session work', async () => {
    for (const [name, path, call] of await userOpsCalls()) {
      const foreign = await call(requestTo(path, 'POST', { origin: 'https://evil.example' }))
      assert.equal(foreign.status, 403, `${name} cross-origin must be 403`)
      const missing = await call(requestTo(path, 'POST', { origin: null }))
      assert.equal(missing.status, 403, `${name} without an Origin must fail closed`)
      const malformed = await call(requestTo(path, 'POST', { origin: 'not-a-url' }))
      assert.equal(malformed.status, 403, `${name} with a malformed Origin must be 403`)
    }
  })

  it('requires a JSON body, and answers 404 in this edition', async () => {
    for (const [name, path, call] of await userOpsCalls()) {
      const formEncoded = await call(requestTo(path, 'POST', { contentType: 'text/plain' }))
      assert.equal(formEncoded.status, 415, `${name} non-JSON must be 415`)
      await notFound(await call(requestTo(path, 'POST')), `${name} (this edition)`)
    }
  })
})

describe('admin page wrappers', () => {
  it('renders the same not-found as an unknown path', async () => {
    for (const [title, module] of [
      ['admin', '../app/admin/page'],
      ['admin/staff', '../app/admin/staff/page'],
      ['admin/audit', '../app/admin/audit/page'],
    ] as const) {
      const { default: page } = (await import(module)) as { default: () => Promise<unknown> }
      // The wrapper contributes only the caller's identity; rendering is the
      // slot's, so render what it returned and require the not-found answer.
      const element = (await page()) as { type: (props: unknown) => unknown; props: unknown }
      assert.equal(typeof element.type, 'function', `${title} must delegate rendering to a slot`)
      assert.throws(
        () => element.type(element.props),
        (error: unknown) => {
          const detail = `${(error as { digest?: string })?.digest ?? ''} ${(error as Error)?.message ?? ''}`
          assert.match(detail, /NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK;404/, `${title} must throw the not-found signal`)
          return true
        },
        `${title} must not render in this edition`,
      )
    }
  })
})
