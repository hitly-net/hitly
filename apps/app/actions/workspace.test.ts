import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

/**
 * Server-action tests for the workspace switcher (hitly#353): the
 * caller-supplied nextPath is a client value, so it is validated before
 * redirect() — an unsafe destination falls back to the default page.
 *
 * Run with: yarn test
 */

const redirects: string[] = []
const cookieWrites: [string, string][] = []

mock.module('next/headers', {
  namedExports: {
    cookies: async () => ({
      set: (name: string, value: string) => {
        cookieWrites.push([name, value])
      },
    }),
  },
})
mock.module('next/navigation', {
  namedExports: {
    redirect: (url: string): never => {
      redirects.push(url)
      throw { __redirect: url }
    },
  },
})
mock.module('next/cache', {
  namedExports: {
    revalidatePath: () => {},
  },
})
mock.module(new URL('../lib/context.ts', import.meta.url).href, {
  namedExports: {
    WORKSPACE_COOKIE: 'hitly-workspace-id',
    getAppContext: async () => ({
      user: { id: 'user-1' },
      workspace: { id: 'ws-1' },
      role: 'member',
      workspaces: [{ id: 'ws-1', name: 'One' }],
    }),
  },
})
mock.module(new URL('../lib/workspace.ts', import.meta.url).href, {
  namedExports: {
    touchWorkspaceUsed: async () => {},
  },
})
mock.module(new URL('../lib/rbac.ts', import.meta.url).href, {
  namedExports: {
    canManageWorkspace: () => false,
  },
})
mock.module(new URL('../lib/workspace-settings.ts', import.meta.url).href, {
  namedExports: {
    parseWorkspaceSettings: () => ({}) as never,
    saveWorkspaceSettings: async () => {},
  },
})

// Loaded lazily so mock.module above is in place before the action module runs.
let actionModule: typeof import('./workspace') | null = null
async function getSwitchWorkspace(): Promise<typeof import('./workspace')['switchWorkspace']> {
  if (!actionModule) actionModule = await import('./workspace')
  return actionModule.switchWorkspace
}

async function switchTo(nextPath?: string): Promise<void> {
  const switchWorkspace = await getSwitchWorkspace()
  try {
    await (nextPath === undefined ? switchWorkspace('ws-1') : switchWorkspace('ws-1', nextPath))
  } catch (error) {
    if (!(error && typeof error === 'object' && '__redirect' in error)) throw error
  }
}

describe('switchWorkspace return URL (hitly#353)', () => {
  it('honours a same-site nextPath including its query', async () => {
    redirects.length = 0
    await switchTo('/inbox/42?focus=notes')
    assert.equal(redirects.at(-1), '/inbox/42?focus=notes')
    assert.deepEqual(cookieWrites.at(-1), ['hitly-workspace-id', 'ws-1'])
  })

  it('defaults to the default page when no nextPath is given', async () => {
    redirects.length = 0
    await switchTo()
    assert.equal(redirects.at(-1), '/')
  })

  for (const unsafe of [
    'https://evil.example/x',
    '//evil.example',
    '/\\evil.example',
    '\\/evil.example',
    '%2f%2fevil.example',
    'javascript:alert(1)',
    '/inbox\r\nSet-Cookie: x=1',
    // Normalised-path host escapes and login-loop forms (hitly#367 §6).
    '/..//evil.example',
    '/%2e%2e//evil.example',
    '/a/..//evil',
    '/.%2f/evil',
    '/./login',
    '/a/../login',
  ]) {
    it(`falls back to the default page for the unsafe nextPath ${JSON.stringify(unsafe)}`, async () => {
      redirects.length = 0
      await switchTo(unsafe)
      assert.equal(redirects.at(-1), '/')
    })
  }
})
