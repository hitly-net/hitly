/**
 * Unit pins for hitly-net/hitly#375: delegated MCP keys stay out of the
 * api_keys allowance, reconnect identity, and connection labelling.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  countsTowardApiKeyAllowance,
  isMcpDelegatedApiKey,
  MCP_DELEGATED_API_KEY_KIND,
  MCP_DELEGATED_API_KEY_NAME,
  MCP_DELEGATED_KEY_ID_PREFIX,
  mcpDelegatedConnectionLabel,
  USER_API_KEY_KIND,
} from './mcp-delegated-keys'

describe('isMcpDelegatedApiKey / countsTowardApiKeyAllowance (#375 point 1)', () => {
  it('user keys count toward the plan allowance', () => {
    const key = { id: 'key_abc123', kind: USER_API_KEY_KIND, name: 'Ingest key' }
    assert.equal(isMcpDelegatedApiKey(key), false)
    assert.equal(countsTowardApiKeyAllowance(key), true)
  })

  it('kind=mcp_delegated never counts toward api_keys', () => {
    const key = { id: 'key_other', kind: MCP_DELEGATED_API_KEY_KIND, name: MCP_DELEGATED_API_KEY_NAME }
    assert.equal(isMcpDelegatedApiKey(key), true)
    assert.equal(countsTowardApiKeyAllowance(key), false)
  })

  it('legacy key_mcp_ ids without kind still stay out of the allowance', () => {
    const key = { id: `${MCP_DELEGATED_KEY_ID_PREFIX}${'a'.repeat(24)}`, kind: null, name: MCP_DELEGATED_API_KEY_NAME }
    assert.equal(isMcpDelegatedApiKey(key), true)
    assert.equal(countsTowardApiKeyAllowance(key), false)
  })

  it('explicit kind=user wins over a misleading name', () => {
    const key = { id: 'key_user', kind: USER_API_KEY_KIND, name: MCP_DELEGATED_API_KEY_NAME }
    assert.equal(isMcpDelegatedApiKey(key), false)
    assert.equal(countsTowardApiKeyAllowance(key), true)
  })
})

describe('mcpDelegatedConnectionLabel (#375 point 3)', () => {
  it('labels delegated rows as connections', () => {
    assert.equal(
      mcpDelegatedConnectionLabel({ id: 'key_mcp_x', name: MCP_DELEGATED_API_KEY_NAME }),
      'Connection · HITLy MCP',
    )
  })

  it('keeps a custom client-facing name under the Connection label', () => {
    assert.equal(
      mcpDelegatedConnectionLabel({ id: 'key_mcp_x', name: 'ChatGPT connector' }),
      'Connection · ChatGPT connector',
    )
  })
})

describe('reconnect identity (#375 point 2 contract)', () => {
  /**
   * Cloud replaces the prior anchor when the same OAuth client reconnects
   * for the same user and project. This pin documents the identity tuple
   * the Cloud authorize path must key on; the behavioural test lives in
   * hitly-cloud's oauth-as suite.
   */
  it('connection identity is (client_id, user_id, project_id, workspace_id)', () => {
    const identity = (clientId: string, userId: string, projectId: string, workspaceId: string) =>
      `${clientId}\0${userId}\0${projectId}\0${workspaceId}`
    assert.equal(
      identity('chatgpt', 'user_1', 'prj_a', 'ws_1'),
      identity('chatgpt', 'user_1', 'prj_a', 'ws_1'),
      'same client+user+project+workspace is one connection',
    )
    assert.notEqual(
      identity('chatgpt', 'user_1', 'prj_a', 'ws_1'),
      identity('claude', 'user_1', 'prj_a', 'ws_1'),
      'a different client is a different connection',
    )
    assert.notEqual(
      identity('chatgpt', 'user_1', 'prj_a', 'ws_1'),
      identity('chatgpt', 'user_1', 'prj_b', 'ws_1'),
      'a different project is a different connection',
    )
    assert.notEqual(
      identity('chatgpt', 'user_1', 'prj_a', 'ws_1'),
      identity('chatgpt', 'user_1', 'prj_a', 'ws_2'),
      'a different workspace is a different connection',
    )
  })
})
