/**
 * M1: regenerating an MCP connection key is refused in lib + actions.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..')

describe('M1: refuse regenerate on MCP delegated keys', () => {
  it('rotateProjectApiKeyRecord refuses delegated keys before rotating', () => {
    const src = readFileSync(path.join(ROOT, 'lib/project-create.ts'), 'utf8')
    const fn = src.slice(src.indexOf('export async function rotateProjectApiKeyRecord'))
    assert.match(fn, /isMcpDelegatedApiKey/)
    assert.match(fn, /Cannot regenerate an MCP connection key/)
    // Gate check must come after the delegated refuse so a delegated row
    // never reaches assertCreatorVerified / hash rotation.
    const refuseAt = fn.indexOf('Cannot regenerate an MCP connection key')
    const gateAt = fn.indexOf('assertCreatorVerified')
    assert.ok(refuseAt >= 0 && gateAt > refuseAt, 'delegated refuse before verified gate')
  })

  it('regenerateProjectApiKey action routes through rotateProjectApiKeyRecord', () => {
    const src = readFileSync(path.join(ROOT, 'actions/projects.ts'), 'utf8')
    const fn = src.slice(src.indexOf('export async function regenerateProjectApiKey'))
    assert.match(fn, /rotateProjectApiKeyRecord/)
  })

  it('authenticateProjectKey refuses delegated rows on the hash path', () => {
    const src = readFileSync(path.join(ROOT, 'lib/approvals.ts'), 'utf8')
    const fn = src.slice(src.indexOf('export async function authenticateProjectKey'))
    const end = fn.indexOf('\nexport async function')
    const body = end > 0 ? fn.slice(0, end) : fn.slice(0, 2500)
    assert.match(body, /isMcpDelegatedApiKey/)
    assert.match(body, /if \(isMcpDelegatedApiKey\(key\)\) return null/)
  })
})
