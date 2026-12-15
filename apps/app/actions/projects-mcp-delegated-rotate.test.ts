/**
 * M1 action path: regenerateProjectApiKey surfaces the lib refusal for
 * MCP connection keys (Cannot regenerate an MCP connection key).
 */
import assert from 'node:assert/strict'
import { before, beforeEach, describe, it, mock } from 'node:test'
import { fakeDb, sim } from '../lib/gate-action-test-harness'

mock.module('next/cache', { namedExports: { revalidatePath: () => undefined } })
mock.module('next/headers', { namedExports: { headers: async () => new Headers() } })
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
    requireDb: () => fakeDb,
    requireTenantWorkspaceId: () => sim.ctx.workspace.id,
  },
})
mock.module(new URL('../lib/require-db.ts', import.meta.url).href, { namedExports: { requireDb: () => fakeDb } })
mock.module(new URL('../lib/events.ts', import.meta.url).href, {
  namedExports: { logProjectEvent: async () => undefined },
})
mock.module(new URL('../lib/rbac.ts', import.meta.url).href, {
  namedExports: {
    canManageWorkspace: () => true,
    canAdminProject: () => true,
    canDecide: () => true,
    getProjectAccess: async () => ({
      project: { workspaceId: sim.ctx.workspace.id, status: 'live' },
      role: 'admin',
    }),
  },
})
mock.module(new URL('../lib/member-guard.ts', import.meta.url).href, {
  namedExports: { guardProjectAdminChange: async () => undefined },
})
mock.module(new URL('../lib/project-config.ts', import.meta.url).href, {
  namedExports: { parseProjectConfig: () => ({}), saveProjectConfig: async () => ({}) },
})
mock.module(new URL('../lib/project-lifecycle.ts', import.meta.url).href, {
  namedExports: {
    deleteProject: async () => ({ ok: true }),
    mutationBlockedForProjectStatus: () => null,
    ingestBlockedForProjectStatus: () => null,
    canUseProjectLifecycle: async () => true,
    setProjectStatus: async () => ({ ok: true, status: 'live' }),
  },
})
mock.module(new URL('../lib/resume-secret.ts', import.meta.url).href, {
  namedExports: { rotateProjectResumeSecret: async () => ({ resumeSecret: 'secret' }) },
})
mock.module(new URL('../lib/request-client.ts', import.meta.url).href, {
  namedExports: { clientFromHeaders: () => ({ channel: 'web' }) },
})
mock.module(new URL('../lib/project-create.ts', import.meta.url).href, {
  namedExports: {
    insertNewProjectApiKey: async () => 'hitly_new',
    rotateProjectApiKeyRecord: async () => {
      throw new Error('Cannot regenerate an MCP connection key')
    },
  },
})
mock.module(new URL('../lib/verified-gate.ts', import.meta.url).href, {
  namedExports: {
    assertCreatorVerified: async () => undefined,
    toGateBlockedResult: () => null,
  },
})
mock.module(new URL('../lib/tier-enforcement.ts', import.meta.url).href, {
  namedExports: {
    assertApiKey: () => undefined,
    apiKeyCount: async () => 0,
    toTierLimitBlockedResult: () => null,
    TierLimitError: class TierLimitError extends Error {},
    TIER_LIMIT_CODE: 'tier_limit_reached',
  },
})

let actions: typeof import('./projects')

before(async () => {
  actions = await import('./projects')
})

beforeEach(() => {
  sim.reset()
})

describe('regenerateProjectApiKey refuses MCP delegated keys (M1)', () => {
  it('surfaces Cannot regenerate an MCP connection key', async () => {
    await assert.rejects(
      () => actions.regenerateProjectApiKey('prj_x', 'key_mcp_aaaaaaaaaaaaaaaaaaaaaaaa'),
      /Cannot regenerate an MCP connection key/,
    )
  })
})
