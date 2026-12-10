import assert from 'node:assert/strict'
import { beforeEach, mock, test } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'

const memberships = [
  { id: 'ws_personal', name: 'Personal', role: 'owner' },
  { id: 'ws_team', name: 'Team', role: 'member' },
]
let active = memberships[0]!
let reads: unknown[] = []
let switches: unknown[] = []

beforeEach(() => {
  active = memberships[0]!
  reads = []
  switches = []
})

mock.module(new URL('../../lib/context.ts', import.meta.url).href, {
  namedExports: {
    getAppContext: async () => ({ workspace: active, role: active.role, user: { id: 'usr_1' }, workspaces: memberships }),
  },
})
mock.module(new URL('../../actions/workspace.ts', import.meta.url).href, {
  namedExports: { switchWorkspace: async (...args: unknown[]) => { switches.push(args) } },
})
mock.module(new URL('../../lib/inbox.ts', import.meta.url).href, {
  namedExports: {
    listInboxItemsForWeb: async (args: unknown) => {
      reads.push(args)
      return { items: [], hasMore: false }
    },
  },
})
mock.module(new URL('../../components/app-shell.tsx', import.meta.url).href, {
  namedExports: { AppShell: ({ children }: { children: ReactNode }) => <section>{children}</section> },
})
mock.module(new URL('../../components/work-item-filters.tsx', import.meta.url).href, {
  namedExports: { WorkItemFilters: ({ workspaceId }: { workspaceId?: string }) => <div data-workspace={workspaceId} /> },
})
mock.module(new URL('../../components/work-item-list.tsx', import.meta.url).href, {
  namedExports: { WorkItemList: () => <div>Items</div> },
})

async function page(workspaceId?: string | string[]) {
  const { default: InboxPage } = await import('./page')
  return InboxPage({ searchParams: Promise.resolve({ workspaceId, scope: 'open', q: 'test', projectId: 'prj_1' }) })
}

test('current and unscoped inboxes query only the active membership', async () => {
  assert.match(renderToStaticMarkup(await page('ws_personal')), /data-workspace="ws_personal"/)
  assert.match(renderToStaticMarkup(await page()), /Items/)
  assert.deepEqual(reads, Array(2).fill({
    workspaceId: 'ws_personal', userId: 'usr_1', workspaceRole: 'owner',
    scope: 'open', q: 'test', projectId: 'prj_1',
  }))
  assert.deepEqual(switches, [])
})

test('another membership displays confirmation without reading or switching', async () => {
  const view = await page('ws_team')
  const html = renderToStaticMarkup(view)
  assert.match(html, /Open Team inbox/)
  assert.match(html, /Open workspace inbox/)
  assert.deepEqual(reads, [])
  assert.deepEqual(switches, [])
})

test('non-member and ambiguous links fail without querying the fallback inbox', async () => {
  for (const id of ['ws_foreign', '', ['ws_team', 'ws_personal']]) {
    await assert.rejects(() => page(id), /NEXT_HTTP_ERROR_FALLBACK;404/)
  }
  assert.deepEqual(reads, [])
  assert.deepEqual(switches, [])
})

test('after a confirmed switch the other membership is queried with its own role', async () => {
  active = memberships[1]!
  assert.match(renderToStaticMarkup(await page('ws_team')), /data-workspace="ws_team"/)
  assert.deepEqual(reads, [{
    workspaceId: 'ws_team', userId: 'usr_1', workspaceRole: 'member',
    scope: 'open', q: 'test', projectId: 'prj_1',
  }])
})
