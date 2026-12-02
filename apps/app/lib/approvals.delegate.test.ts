/**
 * Spine tests for `delegateApproval` (issue #235): handing an open work item
 * to another member of the same project.
 *
 * Needs a real Postgres (same env as approvals.spine.test.ts) and a local
 * evidence sink, because the delegated event is fail-closed: no receipt, no
 * reassignment.
 */
import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { createServer } from 'node:http'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq } from 'drizzle-orm'
import pg from 'pg'
import {
  approvals,
  decisionRecords,
  evidenceReceipts,
  memberships,
  projectApiKeys,
  projectChannels,
  projectEvents,
  projectMemberships,
  projects,
  users,
  workspaces,
} from '@hitly/db/schema'
import { delegateApproval, decideApproval, ingestApproval, parseDecisionBody } from './approvals'
import { generateApiKey } from './keys'
import { newId } from './ids'
import { DELEGATION_NOTE_LIMIT } from './evidence'

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://hitly:hitly@localhost:5432/hitly'
const KEK = process.env.HITLY_ENCRYPTION_KEK
const SINK_PORT = 19997

if (!KEK) {
  throw new Error('HITLY_ENCRYPTION_KEK required for tests')
}

type ReceivedEvent = {
  event_id: string
  event_type: string
  seq: number
  approval_id: string
  integrity: { prev_event_id: string; prev_content_sha256: string; content_sha256: string }
  delegation?: Record<string, unknown>
}

let client: pg.Client
let db: ReturnType<typeof drizzle>
let sinkServer: ReturnType<typeof createServer> | null = null
const receivedEvents: ReceivedEvent[] = []

let workspace: { id: string; name: string; slug: string }
let project: { id: string; workspaceId: string; name: string }
let apiKey: { raw: string; hashed: string; id: string }
let actor: { id: string; email: string }
let delegate: { id: string; email: string }
let second: { id: string; email: string }
let reader: { id: string; email: string }
let outsider: { id: string; email: string }
let stale: { id: string; email: string }

async function insertUser(id: string, email: string) {
  await db.insert(users).values({ id, email, name: email, emailVerified: true, createdAt: new Date(), updatedAt: new Date() })
  return { id, email }
}

before(async () => {
  sinkServer = createServer((req, res) => {
    if (req.method === 'POST' && req.url?.includes('/evidence')) {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        try {
          receivedEvents.push(JSON.parse(body))
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true }))
        } catch {
          res.writeHead(400)
          res.end()
        }
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => sinkServer!.listen(SINK_PORT, '127.0.0.1', () => resolve()))

  client = new pg.Client({ connectionString: DATABASE_URL })
  await client.connect()
  // @ts-expect-error - Client vs Pool type mismatch, works at runtime
  db = drizzle(client)

  workspace = { id: newId('wsp'), name: 'Delegation WS', slug: `delegation-ws-${Date.now()}` }
  await db.insert(workspaces).values(workspace)

  actor = await insertUser(newId('usr'), `actor-${Date.now()}@test.hitly.net`)
  delegate = await insertUser(newId('usr'), `delegate-${Date.now()}@test.hitly.net`)
  second = await insertUser(newId('usr'), `second-${Date.now()}@test.hitly.net`)
  reader = await insertUser(newId('usr'), `reader-${Date.now()}@test.hitly.net`)
  outsider = await insertUser(newId('usr'), `outsider-${Date.now()}@test.hitly.net`)
  stale = await insertUser(newId('usr'), `stale-${Date.now()}@test.hitly.net`)

  await db.insert(memberships).values(
    [actor.id, delegate.id, second.id, reader.id, outsider.id].map((userId) => ({
      id: newId('mem'),
      workspaceId: workspace.id,
      userId,
      role: userId === actor.id ? ('admin' as const) : ('member' as const),
      createdAt: new Date(),
    })),
  )

  project = { id: newId('prj'), workspaceId: workspace.id, name: 'Delegation Project' }
  await db.insert(projects).values({
    ...project,
    plugin: 'mastra',
    credentials: {},
    evidenceSinkType: 'http',
    evidenceSinkConfig: { url: `http://127.0.0.1:${SINK_PORT}/evidence` },
    createdAt: new Date(),
    updatedAt: new Date(),
  })

  // `stale` keeps a project role but lost the workspace membership: an item must
  // never land with someone who left the workspace (defence in depth).
  await db.insert(projectMemberships).values([
    { id: newId('pm'), workspaceId: workspace.id, projectId: project.id, userId: actor.id, role: 'admin', createdAt: new Date() },
    { id: newId('pm'), workspaceId: workspace.id, projectId: project.id, userId: delegate.id, role: 'user', createdAt: new Date() },
    { id: newId('pm'), workspaceId: workspace.id, projectId: project.id, userId: second.id, role: 'user', createdAt: new Date() },
    { id: newId('pm'), workspaceId: workspace.id, projectId: project.id, userId: reader.id, role: 'reader', createdAt: new Date() },
    { id: newId('pm'), workspaceId: workspace.id, projectId: project.id, userId: stale.id, role: 'user', createdAt: new Date() },
  ])

  const generated = generateApiKey()
  apiKey = { raw: generated.raw, hashed: generated.hashed, id: newId('key') }
  await db.insert(projectApiKeys).values({
    id: apiKey.id,
    projectId: project.id,
    workspaceId: workspace.id,
    hashedKey: apiKey.hashed,
    prefix: generated.prefix,
    name: 'Delegation key',
    createdAt: new Date(),
  })
})

after(async () => {
  if (sinkServer) await new Promise<void>((resolve) => sinkServer!.close(() => resolve()))
  if (db && workspace) {
    await db.delete(evidenceReceipts).where(eq(evidenceReceipts.workspaceId, workspace.id))
    await db.delete(decisionRecords).where(eq(decisionRecords.workspaceId, workspace.id))
    await db.delete(projectEvents).where(eq(projectEvents.workspaceId, workspace.id))
    await db.delete(approvals).where(eq(approvals.workspaceId, workspace.id))
    await db.delete(projectApiKeys).where(eq(projectApiKeys.workspaceId, workspace.id))
    await db.delete(projectMemberships).where(eq(projectMemberships.workspaceId, workspace.id))
    await db.delete(projectChannels).where(eq(projectChannels.workspaceId, workspace.id))
    await db.delete(projects).where(eq(projects.workspaceId, workspace.id))
    await db.delete(memberships).where(eq(memberships.workspaceId, workspace.id))
    await db.delete(workspaces).where(eq(workspaces.id, workspace.id))
    for (const person of [actor, delegate, second, reader, outsider, stale]) {
      await db.delete(users).where(eq(users.id, person.id))
    }
  }
  if (client) await client.end()
})

async function ingest() {
  const result = await ingestApproval({
    apiKey: apiKey.raw,
    body: {
      runId: newId('run'),
      workflowId: 'delegation-workflow',
      stepId: 'step-1',
      mastraBaseUrl: 'http://localhost:4111',
      action: { name: 'send-email', args: { to: 'customer@example.com' } },
      suspendPayload: { reason: 'Send this email?', contextMarkdown: 'Context' },
    },
  })
  assert.ok(result.ok, `ingest should succeed: ${result.ok ? '' : result.error}`)
  return result.approval
}

function eventsFor(approvalId: string) {
  return receivedEvents.filter((event) => event.approval_id === approvalId)
}

async function rowsFor(approvalId: string, type: string) {
  return db
    .select()
    .from(projectEvents)
    .where(and(eq(projectEvents.approvalId, approvalId), eq(projectEvents.type, type)))
    .orderBy(projectEvents.createdAt)
}

test('delegating reassigns the item and appends a chained delegated event', async () => {
  const approval = await ingest()
  const expiresAt = approval.expiresAt?.getTime()

  const result = await delegateApproval({
    approvalId: approval.id,
    actorUserId: actor.id,
    toUserId: delegate.id,
    note: 'I am on leave, you own the mailer',
    workspaceId: workspace.id,
  })
  assert.ok(!('error' in result), `delegate should succeed: ${'error' in result ? result.error : ''}`)
  assert.equal(result.assignedUserId, delegate.id)

  const stored = await db.select().from(approvals).where(eq(approvals.id, approval.id)).limit(1)
  assert.equal(stored[0]?.assignedUserId, delegate.id, 'the delegate is the assignee')
  assert.equal(stored[0]?.status, 'pending', 'the item stays open')
  assert.equal(stored[0]?.expiresAt?.getTime(), expiresAt, 'delegating never resets the deadline')

  const receipts = await db
    .select()
    .from(evidenceReceipts)
    .where(eq(evidenceReceipts.approvalId, approval.id))
    .orderBy(evidenceReceipts.seq)
  assert.deepEqual(
    receipts.map((receipt) => receipt.eventType),
    ['requested', 'delegated'],
  )
  assert.equal(receipts[1]?.seq, 2)
  assert.equal(receipts[1]?.evidenceDurable, true, 'a hand-off is durable evidence')

  const event = eventsFor(approval.id).find((row) => row.event_type === 'delegated')
  assert.ok(event, 'the sink received the delegated event')
  assert.equal(event?.seq, 2)
  assert.equal(event?.event_id, receipts[1]?.eventId)
  assert.equal(event?.integrity.prev_event_id, receipts[0]?.eventId, 'delegated chains after requested')
  assert.equal(event?.integrity.prev_content_sha256, receipts[0]?.contentSha256)
  assert.ok(event?.integrity.content_sha256)
  assert.deepEqual(event?.delegation, {
    delegated_at: event?.delegation?.delegated_at,
    actor: { kind: 'human', id: actor.id, display: actor.email },
    by_user_id: actor.id,
    to_user_id: delegate.id,
    note: 'I am on leave, you own the mailer',
  })
  assert.ok(!('from_user_id' in (event?.delegation ?? {})), 'an unassigned item has no delegator')

  const audit = await rowsFor(approval.id, 'delegated')
  assert.equal(audit.length, 1)
  assert.equal(audit[0]?.level, 'info')
  assert.deepEqual(audit[0]?.payload, {
    fromUserId: null,
    toUserId: delegate.id,
    byUserId: actor.id,
    note: 'I am on leave, you own the mailer',
  })
})

test('re-delegation chains every hand-off, recording who held it before', async () => {
  const approval = await ingest()

  const firstHop = await delegateApproval({
    approvalId: approval.id,
    actorUserId: actor.id,
    toUserId: delegate.id,
    note: 'first hop',
    workspaceId: workspace.id,
  })
  assert.ok(!('error' in firstHop))
  const secondHop = await delegateApproval({
    approvalId: approval.id,
    actorUserId: delegate.id,
    toUserId: second.id,
    workspaceId: workspace.id,
  })
  assert.ok(!('error' in secondHop), `the delegate may hand it on: ${'error' in secondHop ? secondHop.error : ''}`)

  const stored = await db.select().from(approvals).where(eq(approvals.id, approval.id)).limit(1)
  assert.equal(stored[0]?.assignedUserId, second.id)

  const delegated = eventsFor(approval.id).filter((row) => row.event_type === 'delegated')
  assert.equal(delegated.length, 2)
  assert.equal(delegated[0]?.seq, 2)
  assert.equal(delegated[1]?.seq, 3)
  assert.equal(delegated[1]?.integrity.prev_event_id, delegated[0]?.event_id)
  assert.equal(delegated[1]?.integrity.prev_content_sha256, delegated[0]?.integrity.content_sha256)
  assert.equal(delegated[1]?.delegation?.from_user_id, delegate.id, 'the previous holder is recorded')
  assert.equal(delegated[1]?.delegation?.by_user_id, delegate.id, 'the delegate was the delegator')
  assert.equal(delegated[1]?.delegation?.to_user_id, second.id)
  assert.ok(!('note' in (delegated[1]?.delegation ?? {})), 'a hand-off without a note omits it')
})

test('delegation refuses self, no-op, readers, non-members and stale members', async () => {
  const approval = await ingest()

  const toSelf = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: actor.id, workspaceId: workspace.id })
  assert.equal('error' in toSelf ? toSelf.status : null, 400)

  const noOp = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: delegate.id, workspaceId: workspace.id })
  assert.ok(!('error' in noOp))
  const again = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: delegate.id, workspaceId: workspace.id })
  assert.equal('error' in again ? again.status : null, 409, 'already assigned to that person')

  const toReader = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: reader.id, workspaceId: workspace.id })
  assert.equal('error' in toReader ? toReader.status : null, 403, 'a reader cannot receive an item')

  const toOutsider = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: outsider.id, workspaceId: workspace.id })
  assert.equal('error' in toOutsider ? toOutsider.status : null, 403, 'not a member of the project')

  const toStale = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: stale.id, workspaceId: workspace.id })
  assert.equal('error' in toStale ? toStale.status : null, 403, 'left the workspace')

  const toGhost = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: newId('usr'), workspaceId: workspace.id })
  assert.equal('error' in toGhost ? toGhost.status : null, 403, 'no such person')

  const toBlank = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: '   ', workspaceId: workspace.id })
  assert.equal('error' in toBlank ? toBlank.status : null, 400, 'a picklist must actually be filled in')

  const missing = await delegateApproval({ approvalId: newId('apr'), actorUserId: actor.id, toUserId: second.id, workspaceId: workspace.id })
  assert.equal('error' in missing ? missing.status : null, 404)

  const otherWorkspace = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: delegate.id, workspaceId: newId('wsp') })
  assert.equal('error' in otherWorkspace ? otherWorkspace.status : null, 404, 'no cross-workspace reach')

  const stored = await db.select().from(approvals).where(eq(approvals.id, approval.id)).limit(1)
  assert.equal(stored[0]?.assignedUserId, delegate.id, 'refusals never move the item')
})

test('delegation refuses an expired or decided item, and settles the expired one', async () => {
  const expiredItem = await ingest()
  await db
    .update(approvals)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(approvals.id, expiredItem.id))
  const expired = await delegateApproval({
    approvalId: expiredItem.id,
    actorUserId: actor.id,
    toUserId: delegate.id,
    workspaceId: workspace.id,
  })
  assert.equal('error' in expired ? expired.status : null, 409)
  const expiredRow = await db.select().from(approvals).where(eq(approvals.id, expiredItem.id)).limit(1)
  assert.equal(expiredRow[0]?.status, 'expired')
  assert.equal(expiredRow[0]?.assignedUserId, null)

  const decidedItem = await ingest()
  const payload = parseDecisionBody({ decision: 'reject', reason: 'Policy looks stale' })
  assert.ok(payload)
  const decideResult = await decideApproval({ approvalId: decidedItem.id, actorUserId: actor.id, payload, workspaceId: workspace.id })
  const decidedRow = await db.select().from(approvals).where(eq(approvals.id, decidedItem.id)).limit(1)
  assert.ok(
    decidedRow[0]?.status === 'decided' || decidedRow[0]?.status === 'failed_resume',
    `the decision is recorded (status ${decidedRow[0]?.status}) ${JSON.stringify(decideResult).slice(0, 300)}`,
  )
  const afterDecision = await delegateApproval({
    approvalId: decidedItem.id,
    actorUserId: actor.id,
    toUserId: delegate.id,
    workspaceId: workspace.id,
  })
  assert.equal('error' in afterDecision ? afterDecision.status : null, 409, 'a decided item cannot be handed on')
  assert.notEqual(decidedRow[0]?.assignedUserId, delegate.id)
})

test('fail-closed: a sink that cannot store the hand-off leaves the item where it was', async () => {
  const approval = await ingest()
  // A sink configured but unreachable is the same failure the decide path
  // treats as fatal: the audit chain must not silently miss a hand-off.
  await db
    .update(projects)
    .set({ evidenceSinkType: 's3', evidenceSinkConfig: {} })
    .where(eq(projects.id, project.id))
  try {
    const result = await delegateApproval({
      approvalId: approval.id,
      actorUserId: actor.id,
      toUserId: delegate.id,
      workspaceId: workspace.id,
    })
    assert.equal('error' in result ? result.status : null, 500)
    const stored = await db.select().from(approvals).where(eq(approvals.id, approval.id)).limit(1)
    assert.equal(stored[0]?.assignedUserId, null, 'no reassignment without the evidence')
    const receipts = await db
      .select()
      .from(evidenceReceipts)
      .where(and(eq(evidenceReceipts.approvalId, approval.id), eq(evidenceReceipts.eventType, 'delegated')))
    assert.equal(receipts.length, 0)
    const failures = await rowsFor(approval.id, 'evidence')
    assert.ok(failures.some((row) => row.level === 'error' && row.message.includes('delegated, fail-closed')))
  } finally {
    await db
      .update(projects)
      .set({ evidenceSinkType: 'http', evidenceSinkConfig: { url: `http://127.0.0.1:${SINK_PORT}/evidence` } })
      .where(eq(projects.id, project.id))
  }
  const recovered = await delegateApproval({ approvalId: approval.id, actorUserId: actor.id, toUserId: delegate.id, workspaceId: workspace.id })
  assert.ok(!('error' in recovered), 'the same delegation works once the sink is back')
})

test('the note is normalised: trimmed, control characters removed, length capped', async () => {
  const approval = await ingest()
  const messy = `  please\r\ntake\tthis one\n\n${'x'.repeat(DELEGATION_NOTE_LIMIT + 200)}  `

  const result = await delegateApproval({
    approvalId: approval.id,
    actorUserId: actor.id,
    toUserId: delegate.id,
    note: messy,
    workspaceId: workspace.id,
  })
  assert.ok(!('error' in result))

  const expected = `please take this one ${'x'.repeat(DELEGATION_NOTE_LIMIT - 'please take this one '.length)}`
  const event = eventsFor(approval.id).find((row) => row.event_type === 'delegated')
  assert.equal(event?.delegation?.note, expected)
  const audit = await rowsFor(approval.id, 'delegated')
  assert.equal(audit[0]?.payload.note, expected)

  const blank = await ingest()
  const blankResult = await delegateApproval({
    approvalId: blank.id,
    actorUserId: actor.id,
    toUserId: delegate.id,
    note: ' \n\t ',
    workspaceId: workspace.id,
  })
  assert.ok(!('error' in blankResult), 'a blank note is simply no note')
  const blankEvent = eventsFor(blank.id).find((row) => row.event_type === 'delegated')
  assert.ok(!('note' in (blankEvent?.delegation ?? {})))
  const blankAudit = await rowsFor(blank.id, 'delegated')
  assert.ok(!('note' in (blankAudit[0]?.payload ?? {})))
})
