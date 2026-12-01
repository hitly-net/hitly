/**
 * Server-side Planned gate for Rules and Channels (issue #234).
 *
 * The Rules page no longer renders a create form, but a server action stays
 * reachable from the network whatever the page renders, so createProjectRule has
 * to refuse on its own. These run the REAL action functions against the same
 * simulated tenant transaction the other gate tests use (commits on a normal
 * return, rolls back on a throw), so they pass only when no rule row can survive
 * the call.
 *
 * deleteProjectRule and toggleProjectChannel are pinned as still live on
 * purpose: rules and channel settings that already exist affect live approvals
 * (lib/approvals.ts applyRules, lib/notify.ts enabled-channel filter), so those
 * two are the escape hatches and must not be gated.
 *
 * Requires --experimental-test-module-mocks (enabled in the package test script).
 */

import assert from 'node:assert/strict'
import { before, beforeEach, describe, it, mock } from 'node:test'
import { sim } from '../lib/gate-action-test-harness'

/**
 * Like the harness fakeDb, but every write is journaled through sim.record so a
 * rolled-back transaction leaves no trace and a committed one is assertable.
 */
const recordingDb = {
  insert: () => ({
    values: async (rows: unknown) => {
      sim.record(`insert:${JSON.stringify(rows)}`, () => undefined)
    },
  }),
  update: () => ({
    set: () => ({
      where: async () => {
        sim.record('update', () => undefined)
      },
    }),
  }),
  delete: () => ({
    where: async () => {
      sim.record('delete', () => undefined)
    },
  }),
}

// ---- module mocks (registered before the action module is imported) ----

mock.module('next/cache', { namedExports: { revalidatePath: () => undefined } })
mock.module('next/navigation', {
  namedExports: {
    redirect: (url: string) => {
      throw { digest: `NEXT_REDIRECT;replace;${url};307;` }
    },
  },
})
mock.module(new URL('../lib/context.ts', import.meta.url).href, {
  namedExports: {
    getAppContext: async () => sim.ctx,
    withAppTenant: <T>(fn: (ctx: typeof sim.ctx) => Promise<T>): Promise<T> => sim.runTx(() => fn(sim.ctx)),
  },
})
mock.module(new URL('../lib/tenant.ts', import.meta.url).href, {
  namedExports: {
    withTenant: <T>(_workspaceId: string, fn: () => Promise<T>): Promise<T> => sim.runTx(fn),
    requireDb: () => recordingDb,
    requireTenantWorkspaceId: () => sim.ctx.workspace.id,
  },
})
mock.module(new URL('../lib/rbac.ts', import.meta.url).href, {
  namedExports: {
    canManageWorkspace: () => true,
    canAdminProject: () => true,
    canDecide: () => true,
    getProjectAccess: async () => ({
      project: { workspaceId: sim.ctx.workspace.id, status: 'active' },
      role: 'admin',
    }),
  },
})
mock.module(new URL('../lib/project-lifecycle.ts', import.meta.url).href, {
  namedExports: {
    deleteProject: async () => undefined,
    mutationBlockedForProjectStatus: () => null,
    setProjectStatus: async () => undefined,
  },
})

let actions: typeof import('../actions/projects')
before(async () => {
  actions = await import('../actions/projects')
})

beforeEach(() => sim.reset())

describe('createProjectRule is refused while Rules are Planned (issue #234)', () => {
  it('rejects and commits no rule row', async () => {
    const form = new FormData()
    form.set('name', 'Refunds over 100')
    form.set('actionName', 'send-refund')
    form.set('slaMinutes', '30')
    form.set('priority', '10')

    await assert.rejects(
      () => actions.createProjectRule('prj_sim', form),
      /planned/i,
      'creating a rule must be refused while Rules are Planned',
    )
    assert.deepEqual(sim.committed, [], 'a refused create must leave no committed write')
  })

  it('refuses a minimal call too, so nothing slips through on missing fields', async () => {
    await assert.rejects(() => actions.createProjectRule('prj_sim', new FormData()), /planned/i)
    assert.deepEqual(sim.committed, [])
  })
})

describe('the escape hatches stay live (issue #234)', () => {
  it('deleteProjectRule still reaches the db — live rules must stay removable', async () => {
    await actions.deleteProjectRule('prj_sim', 'rul_sim')
    assert.deepEqual(sim.committed, ['delete'])
  })

  it('toggleProjectChannel still reaches the db — a muted email channel must be recoverable', async () => {
    await actions.toggleProjectChannel('prj_sim', 'ch_sim', true)
    assert.deepEqual(sim.committed, ['update'])
  })
})
