import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveInboxWorkspace } from './inbox-workspace'
import { listFiltersHref } from './list-filters'

const memberships = [
  { id: 'ws_personal', name: 'Personal' },
  { id: 'ws_team', name: 'Team' },
]

test('ordinary inbox links retain current workspace behavior', () => {
  assert.deepEqual(resolveInboxWorkspace(memberships, 'ws_personal'), { kind: 'current' })
})

test('explicit current workspace is retained in the URL', () => {
  assert.deepEqual(resolveInboxWorkspace(memberships, 'ws_personal', 'ws_personal'), {
    kind: 'current', workspaceId: 'ws_personal',
  })
})

test('another live membership requires an explicit switch', () => {
  assert.deepEqual(resolveInboxWorkspace(memberships, 'ws_personal', 'ws_team'), {
    kind: 'switch', workspace: { id: 'ws_team', name: 'Team' },
  })
})

test('foreign, empty and ambiguous explicit workspace IDs never fall back', () => {
  for (const id of ['ws_foreign', '', ' ws_team ', ['ws_team', 'ws_personal'], ['ws_team']]) {
    assert.deepEqual(resolveInboxWorkspace(memberships, 'ws_personal', id), { kind: 'not-found' })
  }
  assert.deepEqual(resolveInboxWorkspace([], 'ws_personal', 'ws_personal'), { kind: 'not-found' })
})

test('inbox filter links preserve the workspace selection and encode parameters', () => {
  const filters = { scope: 'open' as const, q: 'a & b', projectId: 'prj_1' }
  const href = listFiltersHref('/inbox', filters, 'ws_team')
  assert.equal(href, '/inbox?workspaceId=ws_team&scope=open&q=a+%26+b&projectId=prj_1')
  assert.equal(listFiltersHref('/inbox', { ...filters, q: '' }, 'ws_team'),
    '/inbox?workspaceId=ws_team&scope=open&projectId=prj_1')
  assert.equal(listFiltersHref('/projects/prj_1', filters), '/projects/prj_1?scope=open&q=a+%26+b&projectId=prj_1')
})
