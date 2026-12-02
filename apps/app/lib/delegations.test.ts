/**
 * Delegation visibility (issue #235): the work-item page must show who handed
 * the item to whom, with the note the delegator wrote, and must only offer
 * people who could actually decide the item.
 *
 * Needs a real Postgres (same env as approvals.delegate.test.ts).
 *
 * Run with: DATABASE_URL=... HITLY_ENCRYPTION_KEK=... yarn workspace @hitly/app test
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import {
  approvals,
  decisionRecords,
  evidenceReceipts,
  memberships,
  projectApiKeys,
  projectEvents,
  projectMemberships,
  projects,
  users,
  workspaces,
} from '@hitly/db/schema'
import { ingestApproval } from './approvals'
import { loadDelegations } from './delegations'
import { loadWorkItemPage } from './work-item-page'
import { generateApiKey } from './keys'
import { newId } from './ids'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://hitly:hitly@localhost:5432/hitly'

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL required for tests')
}

let client: pg.Client
let db: ReturnType<typeof drizzle>

const suffix = Date.now()
const workspace = { id: newId('wsp'), name: 'Delegation View WS', slug: `delegation-view-${suffix}` }
const project = { id: newId('prj'), workspaceId: workspace.id, name: 'Delegation View Project' }
const alice = { id: newId('usr'), name: 'Alice Reviewer', email: `alice-${suffix}@test.hitly.net` }
const bob = { id: newId('usr'), name: 'Bob Reviewer', email: `bob-${suffix}@test.hitly.net` }
const reader = { id: newId('usr'), name: 'Rita Reader', email: `rita-${suffix}@test.hitly.net` }
let apiKey: { raw: string; hashed: string; id: string }
let approvalId: string

async function insertPerson(person: { id: string; name: string; email: string }) {
  await db.insert(users).values({
    id: person.id,
    name: person.name,
    email: person.email,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(memberships).values({
    id: newId('mem'),
    workspaceId: workspace.id,
    userId: person.id,
    role: 'member',
    createdAt: new Date(),
  })
}

/** A `delegated` audit row, exactly as delegateApproval writes it. */
async function recordDelegation(args: {
  at: Date
  fromUserId: string | null
  toUserId: string
  byUserId: string
  note?: string
}) {
  const id = newId('evr')
  await db.insert(projectEvents).values({
    id,
    workspaceId: workspace.id,
    projectId: project.id,
    approvalId,
    level: 'info',
    type: 'delegated',
    message: `Delegated to ${args.toUserId}`,
    payload: {
      fromUserId: args.fromUserId,
      toUserId: args.toUserId,
      byUserId: args.byUserId,
      ...(args.note ? { note: args.note } : {}),
    },
    createdAt: args.at,
  })
  return id
}

function pageAs(userId: string) {
  return loadWorkItemPage({ approvalId, userId, workspaceId: workspace.id, workspaceRole: 'member' })
}

before(async () => {
  client = new pg.Client({ connectionString: DATABASE_URL })
  await client.connect()
  // @ts-expect-error - Client vs Pool type mismatch, works at runtime
  db = drizzle(client)

  await db.insert(workspaces).values(workspace)
  await db.insert(projects).values({
    ...project,
    plugin: 'mastra',
    credentials: {},
    evidenceSinkType: 'none',
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await insertPerson(alice)
  await insertPerson(bob)
  await insertPerson(reader)
  await db.insert(projectMemberships).values([
    { id: newId('pm'), workspaceId: workspace.id, projectId: project.id, userId: alice.id, role: 'user', createdAt: new Date() },
    { id: newId('pm'), workspaceId: workspace.id, projectId: project.id, userId: bob.id, role: 'user', createdAt: new Date() },
    { id: newId('pm'), workspaceId: workspace.id, projectId: project.id, userId: reader.id, role: 'reader', createdAt: new Date() },
  ])

  const generated = generateApiKey()
  apiKey = { raw: generated.raw, hashed: generated.hashed, id: newId('key') }
  await db.insert(projectApiKeys).values({
    id: apiKey.id,
    projectId: project.id,
    workspaceId: workspace.id,
    hashedKey: apiKey.hashed,
    prefix: generated.prefix,
    name: 'Delegation view key',
    createdAt: new Date(),
  })
  const ingested = await ingestApproval({
    apiKey: apiKey.raw,
    body: {
      runId: newId('run'),
      workflowId: 'delegation-view-workflow',
      stepId: 'step-1',
      mastraBaseUrl: 'http://localhost:4111',
      action: { name: 'send-email', args: { to: 'customer@example.com' } },
      suspendPayload: { reason: 'Send this email?', contextMarkdown: 'Context' },
    },
  })
  assert.ok(ingested.ok, `ingest should succeed: ${ingested.ok ? '' : ingested.error}`)
  approvalId = ingested.approval.id

  // Alice hands to Bob with a note, then Bob hands back: two hops in the chain.
  const base = new Date()
  await recordDelegation({
    at: new Date(base.getTime() + 60_000),
    fromUserId: null,
    toUserId: bob.id,
    byUserId: alice.id,
    note: 'I am on leave this week',
  })
  await recordDelegation({
    at: new Date(base.getTime() + 120_000),
    fromUserId: bob.id,
    toUserId: alice.id,
    byUserId: bob.id,
  })
})

after(async () => {
  if (!client) return
  await db.delete(evidenceReceipts).where(eq(evidenceReceipts.workspaceId, workspace.id)).catch(() => undefined)
  await db.delete(decisionRecords).where(eq(decisionRecords.workspaceId, workspace.id)).catch(() => undefined)
  await db.delete(projectEvents).where(eq(projectEvents.workspaceId, workspace.id)).catch(() => undefined)
  await db.delete(approvals).where(eq(approvals.workspaceId, workspace.id)).catch(() => undefined)
  await db.delete(projectApiKeys).where(eq(projectApiKeys.workspaceId, workspace.id)).catch(() => undefined)
  await db.delete(projectMemberships).where(eq(projectMemberships.workspaceId, workspace.id)).catch(() => undefined)
  await db.delete(projects).where(eq(projects.workspaceId, workspace.id)).catch(() => undefined)
  await db.delete(memberships).where(eq(memberships.workspaceId, workspace.id)).catch(() => undefined)
  await db.delete(workspaces).where(eq(workspaces.id, workspace.id)).catch(() => undefined)
  for (const person of [alice, bob, reader]) {
    await db.delete(users).where(eq(users.id, person.id)).catch(() => undefined)
  }
  await client.end().catch(() => undefined)
})

test('delegation history lists every hand-off, oldest first, with names and notes', async () => {
  const delegations = await loadDelegations({ approvalId, workspaceId: workspace.id })
  assert.deepEqual(
    delegations.map((hop) => [hop.byName, hop.fromName, hop.toName]),
    [
      ['Alice Reviewer', null, 'Bob Reviewer'],
      ['Bob Reviewer', 'Bob Reviewer', 'Alice Reviewer'],
    ],
  )
  assert.equal(delegations[0]?.note, 'I am on leave this week')
  assert.equal('note' in (delegations[1] ?? {}), false, 'a hand-off without a note carries none')
  assert.ok(delegations[0]!.at.getTime() < delegations[1]!.at.getTime(), 'history is oldest first')
})

test('a hand-off to a person who has since left the workspace is still shown', async () => {
  const id = await recordDelegation({
    at: new Date(Date.now() + 240_000),
    fromUserId: alice.id,
    toUserId: newId('usr'),
    byUserId: alice.id,
  })
  const delegations = await loadDelegations({ approvalId, workspaceId: workspace.id })
  const last = delegations[delegations.length - 1]
  assert.equal(delegations.length, 3)
  assert.equal(last?.toName, 'Former member')
  await db.delete(projectEvents).where(eq(projectEvents.id, id))
})

test('the work-item page carries the chain and never offers readers or the viewer', async () => {
  const page = await pageAs(alice.id)
  assert.ok(page.ok, 'the page loads for a project member')
  assert.deepEqual(page.delegateTargets.map((person) => person.userId), [bob.id])
  assert.equal(page.canDelegate, true)
  assert.equal(page.delegations.length, 2)
  assert.equal(page.delegations[0]?.note, 'I am on leave this week')

  const asReader = await pageAs(reader.id)
  assert.ok(asReader.ok)
  assert.equal(asReader.canDelegate, false, 'readers cannot delegate, so the UI never offers it')
})
