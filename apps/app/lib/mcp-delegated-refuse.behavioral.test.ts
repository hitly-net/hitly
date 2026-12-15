/**
 * M1 behavioural: real rotate + authenticate refuse delegated MCP keys
 * (project-create.ts / approvals.ts). Requires DATABASE_URL + HITLY_ENCRYPTION_KEK.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { eq } from 'drizzle-orm'
import { memberships, projectApiKeys, projectMemberships, projects, users, workspaces } from '@hitly/db/schema'
import { authenticateProjectKey } from './approvals'
import { db } from './db'
import { newId } from './ids'
import { hashApiKey } from './keys'
import { rotateProjectApiKeyRecord } from './project-create'
import { withTenant } from './tenant'

if (!process.env.HITLY_ENCRYPTION_KEK) {
  throw new Error('HITLY_ENCRYPTION_KEK required for tests')
}
if (!db) {
  throw new Error('DATABASE_URL required for tests')
}
const database = db

const workspaceId = newId('wsp')
const userId = newId('usr')
const projectId = newId('prj')
const delegatedKeyId = `key_mcp_${'b'.repeat(24)}`
const delegatedHash = hashApiKey(`hitly_delegated_secret_${delegatedKeyId}`)
const userKeyId = newId('key')

describe('M1 behavioural: refuse regenerate + ingest for mcp_delegated', () => {
  before(async () => {
    await database.insert(workspaces).values({
      id: workspaceId,
      name: 'Delegated refuse',
      slug: `delegated-refuse-${workspaceId.slice(-8)}`,
    })
    await database.insert(users).values({
      id: userId,
      email: `admin-${userId.slice(-8)}@example.com`,
      name: 'Admin',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await database.insert(memberships).values({
      id: newId('mem'),
      workspaceId,
      userId,
      role: 'admin',
      createdAt: new Date(),
    })
    await database.insert(projects).values({
      id: projectId,
      workspaceId,
      name: 'HTTP project',
      plugin: 'http',
      credentials: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await database.insert(projectMemberships).values({
      id: newId('pm'),
      workspaceId,
      projectId,
      userId,
      role: 'admin',
      createdAt: new Date(),
    })
    await database.insert(projectApiKeys).values({
      id: delegatedKeyId,
      workspaceId,
      projectId,
      name: 'HITLy MCP (delegated)',
      hashedKey: delegatedHash,
      prefix: 'hitly_deleg',
      kind: 'mcp_delegated',
      createdAt: new Date(),
    })
    await database.insert(projectApiKeys).values({
      id: userKeyId,
      workspaceId,
      projectId,
      name: 'User key',
      hashedKey: hashApiKey('hitly_user_secret_for_refuse_test'),
      prefix: 'hitly_userx',
      kind: 'user',
      createdAt: new Date(),
    })
  })

  after(async () => {
    await database.delete(projectApiKeys).where(eq(projectApiKeys.workspaceId, workspaceId))
    await database.delete(projectMemberships).where(eq(projectMemberships.workspaceId, workspaceId))
    await database.delete(projects).where(eq(projects.id, projectId))
    await database.delete(memberships).where(eq(memberships.workspaceId, workspaceId))
    await database.delete(users).where(eq(users.id, userId))
    await database.delete(workspaces).where(eq(workspaces.id, workspaceId))
  })

  it('rotateProjectApiKeyRecord throws for an mcp_delegated row', async () => {
    await assert.rejects(
      () =>
        withTenant(workspaceId, () =>
          rotateProjectApiKeyRecord({ projectId, keyId: delegatedKeyId, userId }),
        ),
      /Cannot regenerate an MCP connection key/,
    )
    const after = await database
      .select({ hashedKey: projectApiKeys.hashedKey, kind: projectApiKeys.kind })
      .from(projectApiKeys)
      .where(eq(projectApiKeys.id, delegatedKeyId))
    assert.equal(after[0]?.hashedKey, delegatedHash, 'hash untouched after refuse')
    assert.equal(after[0]?.kind, 'mcp_delegated')
  })

  it('authenticateProjectKey returns null for a delegated secret on the hash path', async () => {
    const result = await withTenant(workspaceId, () =>
      authenticateProjectKey(`hitly_delegated_secret_${delegatedKeyId}`, projectId),
    )
    assert.equal(result, null)
  })

  it('authenticateProjectKey still accepts a user key', async () => {
    const result = await withTenant(workspaceId, () =>
      authenticateProjectKey('hitly_user_secret_for_refuse_test', projectId),
    )
    assert.ok(result)
    assert.equal(result.key.id, userKeyId)
  })

  it('rotateProjectApiKeyRecord still rotates a user key (positive control)', async () => {
    const before = await database
      .select({ hashedKey: projectApiKeys.hashedKey })
      .from(projectApiKeys)
      .where(eq(projectApiKeys.id, userKeyId))
    const plaintext = await withTenant(workspaceId, () =>
      rotateProjectApiKeyRecord({ projectId, keyId: userKeyId, userId }),
    )
    assert.ok(plaintext.startsWith('hitly_'))
    const after = await database
      .select({ hashedKey: projectApiKeys.hashedKey, kind: projectApiKeys.kind })
      .from(projectApiKeys)
      .where(eq(projectApiKeys.id, userKeyId))
    assert.equal(after[0]?.kind, 'user')
    assert.notEqual(after[0]?.hashedKey, before[0]?.hashedKey)
    const auth = await withTenant(workspaceId, () => authenticateProjectKey(plaintext, projectId))
    assert.ok(auth)
    assert.equal(auth.key.id, userKeyId)
  })
})
