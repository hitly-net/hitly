import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  decideWorkspaceInboxLink,
  parseAttentionLink,
  parsePushData,
  parseWorkspaceInboxLink,
} from './linking'

test('parseAttentionLink: hitly://inbox/apr_123', () => {
  const result = parseAttentionLink('hitly://inbox/apr_123')
  assert.deepEqual(result, {
    approvalId: 'apr_123',
    instanceUrl: undefined,
  })
})

test('parseAttentionLink: hitly://inbox/apr_123?host=localhost:3001', () => {
  const result = parseAttentionLink('hitly://inbox/apr_123?host=localhost:3001')
  assert.deepEqual(result, {
    approvalId: 'apr_123',
    instanceUrl: 'https://localhost:3001',
  })
})

test('parseAttentionLink: https://cloud.hitly.net/inbox/apr_123', () => {
  const result = parseAttentionLink('https://cloud.hitly.net/inbox/apr_123')
  assert.deepEqual(result, {
    approvalId: 'apr_123',
    instanceUrl: 'https://cloud.hitly.net',
  })
})

test('parseAttentionLink: https://cloud.hitly.net/inbox/apr_123?host=localhost:3001', () => {
  const result = parseAttentionLink('https://cloud.hitly.net/inbox/apr_123?host=localhost:3001')
  assert.deepEqual(result, {
    approvalId: 'apr_123',
    instanceUrl: 'https://localhost:3001',
  })
})

test('parseAttentionLink: https://example.com/inbox/apr_456', () => {
  const result = parseAttentionLink('https://example.com/inbox/apr_456')
  assert.deepEqual(result, {
    approvalId: 'apr_456',
    instanceUrl: 'https://example.com',
  })
})

test('parseAttentionLink: URL-encoded approval ID', () => {
  const result = parseAttentionLink('hitly://inbox/apr_%40123')
  assert.deepEqual(result, {
    approvalId: 'apr_@123',
    instanceUrl: undefined,
  })
})

test('parseAttentionLink: invalid URL returns null', () => {
  const result = parseAttentionLink('not a url')
  assert.equal(result, null)
})

test('parseAttentionLink: null returns null', () => {
  const result = parseAttentionLink(null)
  assert.equal(result, null)
})

test('parseAttentionLink: undefined returns null', () => {
  const result = parseAttentionLink(undefined)
  assert.equal(result, null)
})

test('parseAttentionLink: wrong path returns null', () => {
  const result = parseAttentionLink('hitly://wrong/apr_123')
  assert.equal(result, null)
})

test('parsePushData: approval type with approvalId', () => {
  const result = parsePushData({ type: 'approval', approvalId: 'apr_123' })
  assert.deepEqual(result, {
    approvalId: 'apr_123',
    instanceUrl: undefined,
  })
})

test('parsePushData: itemId opens the pending item', () => {
  const result = parsePushData({ type: 'approval', itemId: 'apr_item' })
  assert.deepEqual(result, {
    approvalId: 'apr_item',
    instanceUrl: undefined,
  })
})

test('parsePushData: itemId wins over approvalId', () => {
  const result = parsePushData({ type: 'approval', itemId: 'apr_item', approvalId: 'apr_old' })
  assert.deepEqual(result, {
    approvalId: 'apr_item',
    instanceUrl: undefined,
  })
})

test('parsePushData: approval type with approvalId and instanceUrl', () => {
  const result = parsePushData({ type: 'approval', approvalId: 'apr_123', instanceUrl: 'https://cloud.hitly.net' })
  assert.deepEqual(result, {
    approvalId: 'apr_123',
    instanceUrl: 'https://cloud.hitly.net',
  })
})

test('parsePushData: instanceUrl normalization', () => {
  const result = parsePushData({ type: 'approval', approvalId: 'apr_123', instanceUrl: 'localhost:3001' })
  assert.deepEqual(result, {
    approvalId: 'apr_123',
    instanceUrl: 'https://localhost:3001',
  })
})

test('parsePushData: wrong type returns null', () => {
  const result = parsePushData({ type: 'other', approvalId: 'apr_123' })
  assert.equal(result, null)
})

test('parsePushData: missing approvalId returns null', () => {
  const result = parsePushData({ type: 'approval' })
  assert.equal(result, null)
})

test('parsePushData: non-string approvalId returns null', () => {
  const result = parsePushData({ type: 'approval', approvalId: 123 })
  assert.equal(result, null)
})

test('parsePushData: undefined returns null', () => {
  const result = parsePushData(undefined)
  assert.equal(result, null)
})

test('parsePushData: userId passes through for multi-account devices', () => {
  const result = parsePushData({ type: 'approval', approvalId: 'apr_123', userId: 'usr_7' })
  assert.deepEqual(result, { approvalId: 'apr_123', instanceUrl: undefined, userId: 'usr_7' })
})

test('parsePushData: userId key omitted when absent or non-string', () => {
  assert.equal('userId' in (parsePushData({ type: 'approval', approvalId: 'apr_1' }) ?? {}), false)
  assert.equal('userId' in (parsePushData({ type: 'approval', approvalId: 'apr_1', userId: 7 }) ?? {}), false)
})

test('parseWorkspaceInboxLink: https cloud inbox with workspaceId', () => {
  assert.deepEqual(parseWorkspaceInboxLink('https://cloud.hitly.net/inbox?workspaceId=ws_1'), {
    workspaceId: 'ws_1',
  })
})

test('parseWorkspaceInboxLink: hitly scheme inbox with workspaceId', () => {
  assert.deepEqual(parseWorkspaceInboxLink('hitly://inbox?workspaceId=ws_1'), {
    workspaceId: 'ws_1',
  })
})

test('parseWorkspaceInboxLink: trailing slash still matches', () => {
  assert.deepEqual(parseWorkspaceInboxLink('https://cloud.hitly.net/inbox/?workspaceId=ws_1'), {
    workspaceId: 'ws_1',
  })
})

test('parseWorkspaceInboxLink: workspaceId is trimmed', () => {
  assert.deepEqual(parseWorkspaceInboxLink('https://cloud.hitly.net/inbox?workspaceId=%20ws_1%20'), {
    workspaceId: 'ws_1',
  })
})

test('parseWorkspaceInboxLink: item links belong to parseAttentionLink', () => {
  assert.equal(parseWorkspaceInboxLink('https://cloud.hitly.net/inbox/apr_123?workspaceId=ws_1'), null)
  assert.equal(parseWorkspaceInboxLink('hitly://inbox/apr_123?workspaceId=ws_1'), null)
})

test('parseWorkspaceInboxLink: bare inbox without workspaceId returns null', () => {
  assert.equal(parseWorkspaceInboxLink('https://cloud.hitly.net/inbox'), null)
  assert.equal(parseWorkspaceInboxLink('hitly://inbox'), null)
})

test('parseWorkspaceInboxLink: empty or whitespace workspaceId returns null', () => {
  assert.equal(parseWorkspaceInboxLink('https://cloud.hitly.net/inbox?workspaceId='), null)
  assert.equal(parseWorkspaceInboxLink('https://cloud.hitly.net/inbox?workspaceId=%20%20'), null)
})

test('parseWorkspaceInboxLink: wrong path or host returns null', () => {
  assert.equal(parseWorkspaceInboxLink('https://cloud.hitly.net/settings?workspaceId=ws_1'), null)
  assert.equal(parseWorkspaceInboxLink('hitly://workspace?workspaceId=ws_1'), null)
})

test('parseWorkspaceInboxLink: invalid, null, undefined return null', () => {
  assert.equal(parseWorkspaceInboxLink('not a url'), null)
  assert.equal(parseWorkspaceInboxLink(null), null)
  assert.equal(parseWorkspaceInboxLink(undefined), null)
})

const WS_LIST = [
  { id: 'ws_1', name: 'Acme' },
  { id: 'ws_2', name: 'Derek\u2019s personal space' },
]

test('decideWorkspaceInboxLink: active workspace opens directly', () => {
  assert.deepEqual(decideWorkspaceInboxLink('ws_1', 'ws_1', WS_LIST, null), { action: 'open' })
})

test('decideWorkspaceInboxLink: known other workspace needs confirm', () => {
  assert.deepEqual(decideWorkspaceInboxLink('ws_2', 'ws_1', WS_LIST, null), {
    action: 'confirm',
    workspaceName: 'Derek\u2019s personal space',
  })
})

test('decideWorkspaceInboxLink: unknown workspace is rejected when the list loaded', () => {
  assert.deepEqual(decideWorkspaceInboxLink('ws_9', 'ws_1', WS_LIST, null), { action: 'unknown' })
})

test('decideWorkspaceInboxLink: unknown workspace with a failed list is unavailable', () => {
  assert.deepEqual(decideWorkspaceInboxLink('ws_9', 'ws_1', [], 'Workspaces failed to load'), {
    action: 'unavailable',
  })
})
