import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

// The OAuth section of /docs/mcp once claimed "Any other OAuth-capable MCP
// client can connect today" while the /mcp endpoint still answered 403 for
// browser origins outside the allowlist. Pin the accurate wording so the
// overclaim cannot regress before the origin allowlist lands.
const mcpDoc = readFileSync(join(here, '../content/docs/mcp.mdx'), 'utf8')

test('mcp docs sell DCR as self-registration, not as universal connect', () => {
  assert.match(
    mcpDoc,
    /Clients that support OAuth dynamic client registration can register themselves; no pre-registration is needed/,
    'the DCR sentence must claim self-registration only',
  )
  assert.doesNotMatch(
    mcpDoc,
    /any other OAuth-capable MCP client can connect/i,
    'must not claim every OAuth-capable client can connect today',
  )
})

test('mcp docs document the DCR registration contract', () => {
  assert.match(mcpDoc, /registration_endpoint/, 'metadata inventory must name registration_endpoint')
  assert.match(mcpDoc, /must include `authorization_code`/, 'registration must require the authorization_code grant')
  assert.match(mcpDoc, /`refresh_token` alone is refused/, 'refresh-token-only registration must be documented as refused')
  assert.match(mcpDoc, /unrecognized grant types are ignored/, 'unknown grant types must be documented as ignored')
})
