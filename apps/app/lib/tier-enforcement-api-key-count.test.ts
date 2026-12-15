/**
 * S3: apiKeyCount excludes delegated anchors by kind AND by id prefix
 * independently — each predicate has its own pin so dropping either fails.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

const SRC = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'tier-enforcement.ts'), 'utf8')

function extract(name: string): string {
  const start = SRC.indexOf(`export async function ${name}`)
  assert.ok(start >= 0, name)
  const next = SRC.indexOf('\nexport ', start + 10)
  return next > start ? SRC.slice(start, next) : SRC.slice(start)
}

describe('S3: apiKeyCount / delegatedConnectionCount predicates', () => {
  it('apiKeyCount requires kind=user (would fail if removed)', () => {
    const fn = extract('apiKeyCount')
    assert.match(fn, /kind.*=.*'user'|projectApiKeys\.kind.*=.*'user'/)
  })

  it('apiKeyCount excludes key_mcp_ prefix (would fail if removed)', () => {
    const fn = extract('apiKeyCount')
    assert.match(fn, /not like 'key_mcp_%'|not like \"key_mcp_%\"/i)
  })

  it('delegatedConnectionCount includes kind=mcp_delegated', () => {
    const fn = extract('delegatedConnectionCount')
    assert.match(fn, /mcp_delegated/)
  })

  it('delegatedConnectionCount includes legacy key_mcp_ prefix', () => {
    const fn = extract('delegatedConnectionCount')
    assert.match(fn, /key_mcp_%/)
  })
})
