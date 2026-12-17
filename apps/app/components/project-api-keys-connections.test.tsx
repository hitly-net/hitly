/**
 * UI pins for hitly-net/hitly#375 point 3: delegated MCP keys are labelled
 * as connections and revocable (no regenerate — the secret was discarded).
 */
import 'global-jsdom/register'
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ProjectApiKeys } from './project-api-keys'
import { MCP_DELEGATED_API_KEY_NAME } from '@/lib/mcp-delegated-keys'

afterEach(() => cleanup())

describe('ProjectApiKeys connection labelling (#375)', () => {
  it('labels mcp_delegated rows as connections with Revoke, without Regenerate', () => {
    render(
      <ProjectApiKeys
        projectId="p1"
        keys={[
          {
            id: 'key_mcp_aaaaaaaaaaaaaaaaaaaaaaaa',
            name: MCP_DELEGATED_API_KEY_NAME,
            prefix: 'hitly_deadbeef',
            lastUsedAt: null,
            kind: 'mcp_delegated',
          },
          {
            id: 'key_user1',
            name: 'Ingest key',
            prefix: 'hitly_livebeef',
            lastUsedAt: null,
            kind: 'user',
          },
        ]}
        createKey={async () => ({ apiKey: 'hitly_x' })}
      />,
    )
    assert.match(document.body.textContent ?? '', /Connection · HITLy MCP/)
    assert.ok(screen.getByRole('button', { name: 'Revoke' }))
    assert.equal(screen.queryAllByRole('button', { name: 'Regenerate' }).length, 1, 'only the user key can regenerate')
    assert.ok(screen.getByRole('button', { name: 'Delete' }), 'user key keeps Delete')
  })

  it('confirm copy for revoke mentions the inbox stays readable', () => {
    const prompts: string[] = []
    ;(globalThis as { confirm?: (m: string) => boolean }).confirm = (message: string) => {
      prompts.push(message)
      return false
    }
    ;(window as unknown as { confirm?: (m: string) => boolean }).confirm = (message: string) => {
      prompts.push(message)
      return false
    }
    render(
      <ProjectApiKeys
        projectId="p1"
        keys={[
          {
            id: 'key_mcp_bbbbbbbbbbbbbbbbbbbbbbbb',
            name: MCP_DELEGATED_API_KEY_NAME,
            prefix: 'hitly_deadbeef',
            lastUsedAt: null,
            kind: 'mcp_delegated',
          },
        ]}
        createKey={async () => ({ apiKey: 'hitly_x' })}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    assert.equal(prompts.length, 1)
    assert.match(prompts[0] ?? '', /Revoke this agent connection/)
    assert.match(prompts[0] ?? '', /inbox/i)
  })
})
