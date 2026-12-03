import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

/**
 * LIVE tests for the staff-area route wrappers.
 *
 * The wrappers own only Next.js specifics — the caller's identity and the
 * same request policy as sign-out — while every decision belongs to the
 * `@hitly/cloud` slots. In this edition those slots answer 404, which is what
 * these tests prove end to end: the public app exposes no staff surface, and
 * mutating requests without the right origin or content type are rejected
 * before any session work happens.
 *
 * DATABASE_URL is cleared before any module is loaded, so the session lookup
 * resolves to "no caller" regardless of whether the runner has a database.
 */
delete process.env.DATABASE_URL

const BASE = 'http://localhost:3001'

function requestTo(path: string, method: string, options: { origin?: string | null; contentType?: string | null } = {}): NextRequest {
  const headers: Record<string, string> = {}
  if (options.origin !== null) headers['origin'] = options.origin ?? BASE
  if (options.contentType !== null) headers['content-type'] = options.contentType ?? 'application/json'
  return new NextRequest(`${BASE}${path}`, { method, headers, body: method === 'GET' ? undefined : '{}' })
}

async function notFound(response: Response, label: string) {
  assert.equal(response.status, 404, `${label} must be 404`)
  assert.deepEqual(await response.json(), { error: 'not_found' }, `${label} body`)
}

describe('admin API wrappers', () => {
  it('rejects cross-origin and non-JSON mutating requests before any session work', async () => {
    const { POST: grant } = await import('../app/api/v1/admin/staff-roles/route')
    const { DELETE: revoke } = await import('../app/api/v1/admin/staff-roles/[userId]/route')
    const { POST: reauth } = await import('../app/api/v1/admin/reauth/route')
    const mutations: Array<[string, (request: NextRequest, context: { params: Promise<{ userId: string }> }) => Promise<Response>]> = [
      ['staff grant', (request) => grant(request)],
      ['staff revoke', (request, context) => revoke(request, context)],
      ['reauth', (request) => reauth(request)],
    ]
    const params = { params: Promise.resolve({ userId: 'user_1' }) }
    for (const [name, call] of mutations) {
      const crossOrigin = await call(requestTo('/api/v1/admin/x', 'POST', { origin: 'https://evil.example' }), params)
      assert.equal(crossOrigin.status, 403, `${name} cross-origin must be 403`)
      const formEncoded = await call(requestTo('/api/v1/admin/x', 'POST', { contentType: 'text/plain' }), params)
      assert.equal(formEncoded.status, 415, `${name} non-JSON must be 415`)
      await notFound(await call(requestTo('/api/v1/admin/x', 'POST'), params), `${name} (this edition)`)
    }
  })

  it('answers reads with 404 in this edition', async () => {
    const { GET: staff } = await import('../app/api/v1/admin/staff-roles/route')
    const { GET: audit } = await import('../app/api/v1/admin/audit/route')
    await notFound(await staff(), 'staff list')
    await notFound(await audit(requestTo('/api/v1/admin/audit', 'GET')), 'audit list')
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
