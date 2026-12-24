/**
 * MUST-3 (issue #222 review): pin the project-admin gate on the registered-
 * callback server actions with behavioural tests against the real actions.
 *
 * The registry library is mocked only to record whether a mutation ran; the
 * access decision is made by the real code path (`requireProjectAdmin` in
 * actions/projects.ts). Delete the `requireProjectAdmin` call from
 * `projectCallbackMutation` and the non-admin cases here start reaching the
 * registry, so CI fails.
 */
import assert from 'node:assert/strict'
import { before, beforeEach, describe, it, mock } from 'node:test'

type Access = {
  project: { id: string; workspaceId: string; status: string; credentials: Record<string, unknown> }
  role: string | null
}

const state: {
  ctx: { user: { id: string }; role: string; workspace: { id: string } }
  access: Access | null
  admin: boolean
} = {
  ctx: { user: { id: 'user_1' }, role: 'member', workspace: { id: 'ws_1' } },
  access: { project: { id: 'prj_1', workspaceId: 'ws_1', status: 'active', credentials: {} }, role: 'admin' },
  admin: true,
}

const mutationCalls: Array<{ op: string; projectId: string; args: unknown }> = []

mock.module(new URL('../lib/context.ts', import.meta.url).href, {
  namedExports: {
    getAppContext: async () => state.ctx,
    withAppTenant: async (fn: (ctx: unknown) => Promise<unknown>) => fn(state.ctx),
    getSessionUser: async () => null,
    requireSessionUser: async () => {
      throw new Error('no session')
    },
    getWorkspaceRecord: async () => null,
    getMembership: async () => null,
    WORKSPACE_COOKIE: 'hitly-workspace-id',
  },
})

mock.module(new URL('../lib/rbac.ts', import.meta.url).href, {
  namedExports: {
    getProjectAccess: async () => state.access,
    canAdminProject: () => state.admin,
    canDecide: () => true,
    canManageWorkspace: () => true,
  },
})

mock.module(new URL('../lib/events.ts', import.meta.url).href, {
  namedExports: {
    logProjectEvent: async () => undefined,
  },
})

mock.module(new URL('../lib/registered-callbacks.ts', import.meta.url).href, {
  namedExports: {
    addRegisteredCallback: async (projectId: string, input: unknown) => {
      mutationCalls.push({ op: 'add', projectId, args: input })
      return { ok: true as const, callback: { id: 'cb_1' } }
    },
    updateRegisteredCallback: async (projectId: string, id: string, patch: unknown) => {
      mutationCalls.push({ op: 'update', projectId, args: { id, patch } })
      return { ok: true as const, callback: { id } }
    },
    removeRegisteredCallback: async (projectId: string, id: string) => {
      mutationCalls.push({ op: 'remove', projectId, args: { id } })
      return { ok: true as const }
    },
    listRegisteredCallbacks: () => [],
    parseStoredRegisteredCallbacks: () => [],
    validateRegisteredCallback: () => ({ ok: true }),
    REGISTERED_CALLBACKS_KEY: 'registeredCallbacks',
    MAX_REGISTERED_CALLBACKS: 20,
    REGISTERED_CALLBACK_ID_PREFIX: 'cb_',
    MIN_REGISTERED_CALLBACK_SECRET_LENGTH: 16,
  },
})

mock.module('next/cache', { namedExports: { revalidatePath: () => undefined } })
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } })
mock.module('next/navigation', { namedExports: { redirect: () => undefined } })

let actions: typeof import('../actions/projects')
before(async () => {
  actions = await import('../actions/projects')
})
beforeEach(() => {
  mutationCalls.length = 0
  state.ctx = { user: { id: 'user_1' }, role: 'member', workspace: { id: 'ws_1' } }
  state.access = { project: { id: 'prj_1', workspaceId: 'ws_1', status: 'active', credentials: {} }, role: 'admin' }
  state.admin = true
})

const INPUT = { url: 'https://hooks.example.com/hitly', authMode: 'bearer' as const, secret: 'a'.repeat(32) }

describe('registered-callback actions require project admin (MUST-3)', () => {
  it('an admin reaches the registry', async () => {
    const result = await actions.addProjectCallback('prj_1', INPUT)
    assert.equal((result as { ok?: boolean }).ok, true)
    assert.deepEqual(mutationCalls.map((call) => call.op), ['add'])
  })

  it('the no-callback_url toggle is a plain update patch, not a secret rotation', async () => {
    const result = await actions.setProjectCallbackReceiveDecisionsWithoutCallbackUrl('prj_1', 'cb_1', true)
    assert.equal((result as { ok?: boolean }).ok, true)
    assert.deepEqual(mutationCalls, [
      { op: 'update', projectId: 'prj_1', args: { id: 'cb_1', patch: { receiveDecisionsWithoutCallbackUrl: true } } },
    ])
  })

  it('the no-callback_url toggle rejects a non-boolean opt-in without touching the registry', async () => {
    for (const junk of ['true', 'yes', 1, null, {}]) {
      const result = await actions.setProjectCallbackReceiveDecisionsWithoutCallbackUrl(
        'prj_1',
        'cb_1',
        junk as unknown as boolean,
      )
      assert.match(
        String((result as { error?: string }).error ?? ''),
        /must be a boolean/,
        `${JSON.stringify(junk)} must be rejected`,
      )
    }
    assert.equal(mutationCalls.length, 0, 'no registry write for a non-boolean opt-in')
  })

  for (const [name, mutate] of [
    ['addProjectCallback', () => actions.addProjectCallback('prj_1', INPUT)],
    ['rotateProjectCallbackSecret', () => actions.rotateProjectCallbackSecret('prj_1', 'cb_1', 'b'.repeat(32))],
    ['removeProjectCallback', () => actions.removeProjectCallback('prj_1', 'cb_1')],
    [
      'setProjectCallbackReceiveDecisionsWithoutCallbackUrl',
      () => actions.setProjectCallbackReceiveDecisionsWithoutCallbackUrl('prj_1', 'cb_1', true),
    ],
  ] as const) {
    it(`${name} refuses a plain project member without touching the registry`, async () => {
      state.admin = false
      if (state.access) state.access.role = 'member'
      const result = await mutate()
      assert.equal(mutationCalls.length, 0, `${name} mutated the registry for a non-admin`)
      assert.match(String((result as { error?: string }).error ?? ''), /Forbidden/)
    })

    it(`${name} refuses a member of another workspace without touching the registry`, async () => {
      state.ctx = { user: { id: 'user_2' }, role: 'member', workspace: { id: 'ws_other' } }
      state.admin = false
      if (state.access) state.access.role = 'member'
      const result = await mutate()
      assert.equal(mutationCalls.length, 0, `${name} mutated the registry for a foreign user`)
      assert.match(String((result as { error?: string }).error ?? ''), /Forbidden/)
    })

    it(`${name} refuses an unknown project without touching the registry`, async () => {
      state.access = null
      state.admin = false
      const result = await mutate()
      assert.equal(mutationCalls.length, 0, `${name} mutated the registry for an unknown project`)
      assert.match(String((result as { error?: string }).error ?? ''), /Forbidden/)
    })

    it(`${name} refuses an archived project without touching the registry`, async () => {
      if (state.access) state.access.project.status = 'archived'
      const result = await mutate()
      assert.equal(mutationCalls.length, 0, `${name} mutated the registry for an archived project`)
      assert.match(String((result as { error?: string }).error ?? ''), /archived/i)
    })
  }
})
