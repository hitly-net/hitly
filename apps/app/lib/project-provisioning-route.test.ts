import assert from 'node:assert/strict'
import { before, beforeEach, test, mock } from 'node:test'
import { NextResponse } from 'next/server'
import { TierLimitError } from './tier-enforcement'
import { VerifiedEmailRequiredError } from './verified-gate'

const state = {
  authenticated: true,
  role: 'owner',
  found: true,
  canAdmin: true,
  status: 'live',
  calls: [] as unknown[],
  failure: null as Error | null,
  rolledBack: false,
}

beforeEach(() => {
  Object.assign(state, { authenticated: true, role: 'owner', found: true, canAdmin: true, status: 'live',
    calls: [], failure: null, rolledBack: false })
})

const session = { user: { id: 'usr_1', name: 'Owner', email: 'owner@example.test' } }

mock.module(new URL('./api-session.ts', import.meta.url).href, {
  namedExports: {
    WORKSPACE_HEADER: 'x-hitly-workspace-id',
    withApiTenant: async (fn: (ctx: unknown) => Promise<NextResponse>) => {
      if (!state.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      try {
        return await fn({ session, role: state.role, workspace: { id: 'ws_1' } })
      } catch (error) {
        state.rolledBack = true
        throw error
      }
    },
  },
})

mock.module(new URL('./api-project.ts', import.meta.url).href, {
  namedExports: {
    requireApiProject: async (id: string) => {
      if (!state.found || id !== 'prj_1') {
        return { ok: false, error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
      }
      return { ok: true, session, canAdmin: state.canAdmin, access: { project: { status: state.status } } }
    },
  },
})

mock.module(new URL('./project-create.ts', import.meta.url).href, {
  namedExports: {
    insertNewProject: async (args: unknown) => {
      state.calls.push(args)
      if (state.failure) throw state.failure
      return 'prj_1'
    },
    insertNewProjectApiKey: async (args: unknown) => {
      state.calls.push(args)
      if (state.failure) throw state.failure
      return 'hitly_test_key'
    },
  },
})

let projects: typeof import('../app/api/v1/projects/route')
let keys: typeof import('../app/api/v1/projects/[id]/api-keys/route')
before(async () => {
  projects = await import('../app/api/v1/projects/route')
  keys = await import('../app/api/v1/projects/[id]/api-keys/route')
})

const body = { name: 'Approvals', plugin: 'temporal' }
// Cookie-authenticated requests must carry a same-site Origin (session-route parity).
const request = (data: unknown, headers: Record<string, string> = {}) =>
  new Request('http://localhost:3001/api/v1/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3001', ...headers },
    body: JSON.stringify(data),
  })
const createKey = (req = request({ name: 'Worker' }), id = 'prj_1') =>
  keys.POST(req, { params: Promise.resolve({ id }) })

test('workspace owner and admin can create a project using the shared helper', async () => {
  for (const role of ['owner', 'admin']) {
    state.role = role
    const response = await projects.POST(request(body))
    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), { id: 'prj_1' })
  }
  assert.deepEqual(state.calls, Array(2).fill({ userId: 'usr_1', ...body, description: undefined }))
})

test('project admin receives the new key exactly once in a non-cacheable response', async () => {
  state.role = 'member'
  const response = await createKey()
  assert.equal(response.status, 201)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { apiKey: 'hitly_test_key' })
  assert.deepEqual(state.calls, [{ projectId: 'prj_1', userId: 'usr_1', name: 'Worker' }])
})

test('both endpoints reject callers without a session', async () => {
  state.authenticated = false
  assert.equal((await projects.POST(request(body))).status, 401)
  assert.equal((await createKey()).status, 401)
  assert.deepEqual(state.calls, [])
})

test('workspace members cannot create projects; non-project-admins cannot create keys', async () => {
  state.role = 'member'
  state.canAdmin = false
  assert.equal((await projects.POST(request(body))).status, 403)
  assert.equal((await createKey()).status, 403)
  assert.deepEqual(state.calls, [])
})

test('foreign projects and explicit non-member workspace selections cannot create resources', async () => {
  assert.equal((await createKey(request({}), 'prj_foreign')).status, 404)
  const headers = { 'x-hitly-workspace-id': 'ws_foreign' }
  assert.equal((await projects.POST(request(body, headers))).status, 403)
  assert.equal((await createKey(request({}, headers))).status, 403)
  assert.deepEqual(state.calls, [])
})

test('archived projects reject key creation', async () => {
  state.status = 'archived'
  assert.equal((await createKey()).status, 409)
  assert.deepEqual(state.calls, [])
})

test('invalid input and untrusted browser origins are refused without writes', async () => {
  for (const bad of [
    null,
    [],
    {},
    { name: 'x', plugin: 'unknown' },
    { ...body, description: 1 },
    { name: '   ', plugin: 'temporal' }, // P4-NAME-WHITESPACE-ALLOWED
    { name: 'x'.repeat(256), plugin: 'temporal' },
    { ...body, name: 'bad\u0000name' },
    { ...body, description: 'bad\u0000desc' },
  ]) {
    assert.equal((await projects.POST(request(bad))).status, 400)
  }
  for (const bad of [{ name: 1 }, { name: 'k'.repeat(256) }, { name: 'bad\u0000key' }]) {
    assert.equal((await createKey(request(bad))).status, 400)
  }
  const origin = { origin: 'https://untrusted.invalid' }
  assert.equal((await projects.POST(request(body, origin))).status, 403)
  assert.equal((await createKey(request({}, origin))).status, 403)
  const form = { 'content-type': 'text/plain' }
  assert.equal((await projects.POST(request(body, form))).status, 415)
  assert.equal((await createKey(request({}, form))).status, 415)
  assert.deepEqual(state.calls, [])
})

test('a cookie request with a missing Origin is refused like a foreign one (R6-ORIGIN-NULL-ALLOWED)', async () => {
  const noOrigin = (url: string, data: unknown) =>
    new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
  assert.equal((await projects.POST(noOrigin('http://localhost:3001/api/v1/projects', body))).status, 403)
  const keyResponse = await keys.POST(
    noOrigin('http://localhost:3001/api/v1/projects/prj_1/api-keys', { name: 'Worker' }),
    { params: Promise.resolve({ id: 'prj_1' }) },
  )
  assert.equal(keyResponse.status, 403)
  assert.deepEqual(state.calls, [])
})

test('a bearer client may omit Origin, but null or foreign Origin is still refused', async () => {
  const bearer = { authorization: 'Bearer session-token-under-test' }
  const noOrigin = (url: string, data: unknown, headers: Record<string, string> = {}) =>
    new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(data),
    })
  // Bearer + no Origin: accepted, the write proceeds.
  assert.equal(
    (await projects.POST(noOrigin('http://localhost:3001/api/v1/projects', body, bearer))).status,
    201,
  )
  assert.equal(
    (await keys.POST(
      noOrigin('http://localhost:3001/api/v1/projects/prj_1/api-keys', { name: 'Worker' }, bearer),
      { params: Promise.resolve({ id: 'prj_1' }) },
    )).status,
    201,
  )
  state.calls = []
  // Bearer + Origin: null and Bearer + foreign origin both stay 403.
  for (const origin of ['null', 'https://untrusted.invalid']) {
    assert.equal(
      (await projects.POST(noOrigin('http://localhost:3001/api/v1/projects', body, { ...bearer, origin }))).status,
      403,
    )
    assert.equal(
      (await keys.POST(
        noOrigin('http://localhost:3001/api/v1/projects/prj_1/api-keys', { name: 'Worker' }, { ...bearer, origin }),
        { params: Promise.resolve({ id: 'prj_1' }) },
      )).status,
      403,
    )
  }
  assert.deepEqual(state.calls, [])
})

test('an omitted api-keys body is accepted as no optional fields', async () => {
  const emptyBody = new Request('http://localhost:3001/api/v1/projects/prj_1/api-keys', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
  })
  const response = await keys.POST(emptyBody, { params: Promise.resolve({ id: 'prj_1' }) })
  assert.equal(response.status, 201)
  assert.deepEqual(state.calls, [{ projectId: 'prj_1', userId: 'usr_1', name: undefined }])
})

test('email and tier gate errors leave the transaction before becoming REST refusals', async () => {
  for (const [run, limitKey] of [
    [() => projects.POST(request(body)), 'live_projects'],
    [() => createKey(), 'api_keys'],
  ] as const) {
    state.failure = new VerifiedEmailRequiredError()
    state.rolledBack = false
    const email = await run()
    assert.equal(email.status, 403)
    assert.equal((await email.json()).error, 'email_not_verified')
    assert.equal(state.rolledBack, true)
    state.failure = new TierLimitError({ code: 'tier_limit_reached', limitKey, message: 'At limit', limit: 1, usage: 1 })
    state.rolledBack = false
    const tier = await run()
    assert.equal(tier.status, 402)
    assert.equal((await tier.json()).code, 'tier_limit_reached')
    assert.equal(state.rolledBack, true)
  }
})
