/**
 * MUST-3 (issue #222 review): pin the admin gate on the real callbacks REST
 * route, not just on the injectable handler core.
 *
 * `lib/registered-callbacks-route.test.ts` exercises the handler core with
 * injected deps; it cannot notice the route module handing the core a forged
 * `canAdmin`. These tests import the actual route module and mock only the
 * auth/registry edges, so:
 *   - drop `canAdmin: ctx.canAdmin` (or hardcode it true) in route.ts and the
 *     non-admin cases below start reaching the registry and fail;
 *   - drop the admin check in the handler core and they fail too.
 */
import assert from 'node:assert/strict'
import { before, beforeEach, describe, it, mock } from 'node:test'
import { NextResponse } from 'next/server'

const CREDENTIALS = { registeredCallbacks: [] }

const state: {
  found: boolean
  canAdmin: boolean
  workspaceId: string
  calls: string[]
} = {
  found: true,
  canAdmin: true,
  workspaceId: 'ws_1',
  calls: [],
}

function reset(): void {
  state.found = true
  state.canAdmin = true
  state.workspaceId = 'ws_1'
  state.calls = []
}

beforeEach(reset)

mock.module(new URL('./api-project.ts', import.meta.url).href, {
  namedExports: {
    requireApiProject: async () => {
      state.calls.push('requireApiProject')
      if (!state.found) {
        return { ok: false, error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
      }
      return {
        ok: true,
        canAdmin: state.canAdmin,
        access: { project: { id: 'prj_1', workspaceId: state.workspaceId, credentials: CREDENTIALS } },
      }
    },
  },
})

mock.module(new URL('./api-session.ts', import.meta.url).href, {
  namedExports: {
    // The route wraps each handler in withApiTenant; the real one opens the
    // tenant scope, the stub just runs the callback.
    withApiTenant: async (fn: () => Promise<NextResponse>) => fn(),
  },
})

mock.module(new URL('./registered-callbacks.ts', import.meta.url).href, {
  namedExports: {
    listRegisteredCallbacks: () => {
      state.calls.push('list')
      return [{ id: 'cb_1', url: 'https://hooks.example.com/hitly', authMode: 'bearer', fingerprint: 'deadbeef' }]
    },
    addRegisteredCallback: async () => {
      state.calls.push('add')
      return { ok: true, callback: { id: 'cb_1', fingerprint: 'deadbeef' } }
    },
    updateRegisteredCallback: async (_projectId: string, id: string) => {
      state.calls.push('update')
      return { ok: true, callback: { id, fingerprint: 'deadbeef' } }
    },
    removeRegisteredCallback: async () => {
      state.calls.push('remove')
      return { ok: true }
    },
    parseStoredRegisteredCallbacks: () => [],
    validateRegisteredCallback: () => ({ ok: true }),
    REGISTERED_CALLBACKS_KEY: 'registeredCallbacks',
    MAX_REGISTERED_CALLBACKS: 20,
    REGISTERED_CALLBACK_ID_PREFIX: 'cb_',
    MIN_REGISTERED_CALLBACK_SECRET_LENGTH: 16,
  },
})

// Imported lazily (after the mocks above) so the route module picks up the
// stubbed auth/registry edges.
let route: typeof import('../app/api/v1/projects/[id]/callbacks/route')
before(async () => {
  route = await import('../app/api/v1/projects/[id]/callbacks/route')
})

const params = { params: Promise.resolve({ id: 'prj_1' }) }
const postRequest = (body: unknown): Request =>
  new Request('https://hitly.test/api/v1/projects/prj_1/callbacks', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
const patchRequest = (body: unknown): Request => postRequest(body)
const deleteRequest = (id: string): Request =>
  new Request(`https://hitly.test/api/v1/projects/prj_1/callbacks?id=${id}`, { method: 'DELETE' })

const WRITE_BODY = { url: 'https://hooks.example.com/hitly', authMode: 'bearer', secret: 'a'.repeat(32) }

/** Every mutation verb, so no handler can lose the gate unnoticed. */
const MUTATIONS: Array<[string, (bodyId: string) => Promise<NextResponse>]> = [
  ['POST', () => route.POST(postRequest(WRITE_BODY), params)],
  ['PATCH', (id) => route.PATCH(patchRequest({ id, secret: 'b'.repeat(32) }), params)],
  ['DELETE', (id) => route.DELETE(deleteRequest(id), params)],
]

describe('callbacks REST route is admin-only (MUST-3)', () => {
  it('GET returns the public registry to a project admin', async () => {
    const response = await route.GET(new Request('https://hitly.test/api/v1/projects/prj_1/callbacks'), params)
    assert.equal(response.status, 200)
    assert.deepEqual(state.calls, ['requireApiProject', 'requireApiProject', 'list'])
    const body = await response.clone().json()
    assert.deepEqual(Object.keys(body), ['callbacks'])
    assert.equal(JSON.stringify(body).includes('secret'), false, 'public rows must not carry a secret field')
  })

  it('GET is a 403 for a project member and never reads the registry', async () => {
    state.canAdmin = false
    const response = await route.GET(new Request('https://hitly.test/api/v1/projects/prj_1/callbacks'), params)
    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: 'Forbidden' })
    assert.deepEqual(state.calls, ['requireApiProject'], 'list ran for a non-admin')
  })

  it('GET is a 404 for a project outside the caller workspace and never reads the registry', async () => {
    state.found = false
    const response = await route.GET(new Request('https://hitly.test/api/v1/projects/prj_1/callbacks'), params)
    assert.equal(response.status, 404)
    assert.deepEqual(state.calls, ['requireApiProject'], 'list ran for an inaccessible project')
  })

  for (const [name, run] of MUTATIONS) {
    it(`${name} is a 403 for a project member and the registry is not mutated`, async () => {
      state.canAdmin = false
      const response = await run('cb_1')
      assert.equal(response.status, 403)
      assert.deepEqual(await response.json(), { error: 'Forbidden' })
      assert.deepEqual(state.calls, ['requireApiProject'], `${name} mutated the registry for a non-admin`)
    })

    it(`${name} is a 404 for a project outside the caller workspace and the registry is not mutated`, async () => {
      state.found = false
      const response = await run('cb_1')
      assert.equal(response.status, 404)
      assert.deepEqual(state.calls, ['requireApiProject'], `${name} mutated the registry for an inaccessible project`)
    })

    it(`${name} reaches the registry for a project admin`, async () => {
      const response = await run('cb_1')
      assert.ok([200, 201].includes(response.status), `${name} blocked an admin: ${response.status}`)
      assert.deepEqual(state.calls.slice(1), [name === 'POST' ? 'add' : name === 'PATCH' ? 'update' : 'remove'])
    })
  }
})
