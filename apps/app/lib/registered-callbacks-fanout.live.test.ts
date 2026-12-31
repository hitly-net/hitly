/**
 * Registered callbacks that opt in to "Receive decisions with no callback_url",
 * end to end. An ask created WITHOUT a callback_url stores no resumeUrl and by
 * default receives no callback at all — HITLy never guesses a target. When an
 * operator has opted a registration in (Project settings → Callbacks), the
 * decision is delivered to every opted-in registration, independently, each
 * authenticated with that registration's own secret — and to no one else.
 *
 * Pins (real Postgres, real decide path, real localhost receivers):
 * - on/off/mixed: every opted-in registration is POSTed exactly once in each
 *   auth mode (bearer, standard-webhooks, hub-signature-256), opted-out
 *   registrations get nothing, and all deliveries share one logical event id;
 * - a per-request cb_auth_token never rides the fan-out — the registered
 *   secret owns the credential, and signature modes carry no Authorization at all;
 * - an ask that DOES specify a callback_url is delivered to that URL alone and
 *   never fans out, even when another registration is opted in;
 * - expiry, reviewer cancel, requester cancel, and an ignored ask send nothing
 *   to opted-in registrations, even when the ask opted into lifecycle events;
 * - a failing receiver surfaces as failed_resume / callbackDelivery 'failed'
 *   while healthy receivers still get their one delivery; retryResume re-sends
 *   to EVERY opted-in receiver with the SAME x-hitly-event-id and body
 *   event_id, and the read returns to 'none' once every delivery succeeds;
 * - a fully successful fan-out reads callbackDelivery 'none', exactly like a
 *   no-callback ask with no opt-in — the requester never had a callback of its
 *   own either way.
 *
 * Run with: DATABASE_URL=... HITLY_ENCRYPTION_KEK=... yarn workspace @hitly/app test
 */

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { approvals, projects } from '@hitly/db/schema'
import { verifyHubSignature256, verifyStandardWebhookSignature } from '@hitly/plugin-http'
import { GET as getApprovalById } from '../app/api/v1/approvals/[id]/route'
import {
  cancelApproval,
  cancelApprovalAsRequester,
  decideApproval,
  retryResume,
} from './approvals'
import { expireOverdueApprovals } from './housekeeping/jobs'
import { addRegisteredCallback, removeRegisteredCallback } from './registered-callbacks'
import { decodeTenantJson } from './tenant-crypto'
import { withTenant } from './tenant'
import {
  closeM0hFixture,
  createM0hFixture,
  ingestHttpAsk,
  startCapturingReceiver,
  type CapturedHit,
  type CapturingReceiver,
  type M0hFixture,
} from './m0h-fixture'

if (!process.env.HITLY_ENCRYPTION_KEK) throw new Error('HITLY_ENCRYPTION_KEK required for tests')
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required for tests')

const BEARER_SECRET = 'sk_live_fanout_bearer_0123456789abcdef'
const OFF_ROW_SECRET = 'sk_live_fanout_optedout_0123456789abcd'
const EXACT_ROW_SECRET = 'sk_live_fanout_exacturl_0123456789ab'
// The Standard Webhooks secret is base64 after the prefix, 32 decoded bytes.
const SW_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILBoZOmcl7kmhqg0bz+XVZY8='
const HUB_SECRET = "Fan-out hub secret, not the GitHub one"
const PER_REQUEST_TOKEN = 'cb_tok_fanout_per_request_9f3a1c'
const ALL_LIFECYCLE = ['presented', 'opened', 'cancelled', 'expired']

let fixture: M0hFixture
let receiver: CapturingReceiver

before(async () => {
  fixture = await createM0hFixture()
  receiver = await startCapturingReceiver()
})

after(async () => {
  await receiver?.close()
  if (fixture) await closeM0hFixture(fixture)
})

async function register(
  url: string,
  authMode: 'bearer' | 'standard-webhooks' | 'hub-signature-256',
  secret: string,
  receive: boolean,
): Promise<void> {
  const result = await withTenant(fixture.workspaceId, () =>
    addRegisteredCallback(fixture.projectId, {
      url,
      authMode,
      secret,
      receiveDecisionsWithoutCallbackUrl: receive,
    }),
  )
  if ('error' in result) throw new Error(`register failed: ${result.error}`)
}

async function unregisterAll(): Promise<void> {
  const rows = await fixture.db
    .select({ credentials: projects.credentials })
    .from(projects)
    .where(eq(projects.id, fixture.projectId))
    .limit(1)
  const credentials = (await decodeTenantJson(fixture.workspaceId, rows[0]!.credentials)) as Record<string, unknown>
  const bag = Array.isArray(credentials.registeredCallbacks)
    ? (credentials.registeredCallbacks as Array<{ id: string }>)
    : []
  for (const entry of bag) {
    await withTenant(fixture.workspaceId, () => removeRegisteredCallback(fixture.projectId, entry.id))
  }
}

async function decide(approvalId: string): Promise<string> {
  const decided = await decideApproval({
    approvalId,
    actorUserId: fixture.reviewerId,
    payload: { decision: 'accept' },
    workspaceId: fixture.workspaceId,
  })
  if ('error' in decided) throw new Error(`decide failed: ${decided.error}`)
  return decided.status
}

/** One fresh ask created WITHOUT callback_url, decided by the reviewer. */
async function decideNoCallbackAsk(
  body: Record<string, unknown> = {},
): Promise<{ id: string; status: string }> {
  const { id } = await ingestHttpAsk(fixture, receiver.url, { resumeUrl: undefined, ...body })
  return { id, status: await decide(id) }
}

async function readRest(approvalId: string): Promise<Record<string, unknown>> {
  const response = await getApprovalById(
    new Request(`https://hitly.example/api/v1/approvals/${approvalId}`, {
      headers: { authorization: `Bearer ${fixture.apiKey}` },
    }),
    { params: Promise.resolve({ id: approvalId }) },
  )
  assert.equal(response.status, 200)
  return (await response.json()) as Record<string, unknown>
}

function hitsForPath(hits: CapturedHit[], path: string): CapturedHit[] {
  return hits.filter((hit) => hit.path === path)
}

test('asks without callback_url reach every opted-in registration in every auth mode, and skip opted-out ones', async () => {
  await unregisterAll()
  const before = receiver.hits.length
  await register(`${receiver.url}/fo/bearer`, 'bearer', BEARER_SECRET, true)
  await register(`${receiver.url}/fo/stwh`, 'standard-webhooks', SW_SECRET, true)
  await register(`${receiver.url}/fo/hub`, 'hub-signature-256', HUB_SECRET, true)
  await register(`${receiver.url}/fo/off`, 'bearer', OFF_ROW_SECRET, false)

  const { status } = await decideNoCallbackAsk()
  assert.equal(status, 'decided', 'delivering to opted-in callbacks must not fail the ask')

  const hits = receiver.hits.slice(before)
  assert.deepEqual(
    ['/fo/bearer', '/fo/stwh', '/fo/hub', '/fo/off'].map((p) => [p, hitsForPath(hits, p).length]),
    [
      ['/fo/bearer', 1],
      ['/fo/stwh', 1],
      ['/fo/hub', 1],
      ['/fo/off', 0],
    ],
    'each opted-in registration gets exactly one POST; the opted-out one gets none',
  )

  const bearerHit = hitsForPath(hits, '/fo/bearer')[0]!
  assert.equal(bearerHit.headers['authorization'], `Bearer ${BEARER_SECRET}`)

  const stwhHit = hitsForPath(hits, '/fo/stwh')[0]!
  assert.equal(stwhHit.headers['authorization'], undefined, 'signature modes carry no Authorization')
  const stwhVerified = verifyStandardWebhookSignature({
    secret: SW_SECRET,
    rawBody: stwhHit.rawBody,
    webhookIdHeader: stwhHit.headers['webhook-id'],
    timestampHeader: stwhHit.headers['webhook-timestamp'],
    signatureHeader: stwhHit.headers['webhook-signature'],
  })
  assert.equal(stwhVerified.ok, true, `receiver verifies: ${'reason' in stwhVerified ? stwhVerified.reason : ''}`)

  const hubHit = hitsForPath(hits, '/fo/hub')[0]!
  assert.equal(hubHit.headers['authorization'], undefined)
  assert.deepEqual(
    verifyHubSignature256({ secret: HUB_SECRET, rawBody: hubHit.rawBody, signatureHeader: hubHit.headers['x-hub-signature-256'] }),
    { ok: true },
  )

  // One logical decision, one event id — receivers must dedupe on it.
  const eventIds = [bearerHit, stwhHit, hubHit].map((hit) => hit.headers['x-hitly-event-id'])
  assert.equal(eventIds[0], eventIds[1], 'the fan-out shares one event id')
  assert.equal(eventIds[1], eventIds[2])
  for (const hit of [bearerHit, stwhHit, hubHit]) {
    assert.ok(eventIds[0], 'event id header present')
    assert.equal(hit.body['event_id'], eventIds[0], 'body event_id matches the header')
    assert.equal(hit.body['type'], 'decided')
  }
  await unregisterAll()
})

test('the per-request cb_auth_token never rides the fan-out; the registered secret owns the credential', async () => {
  await unregisterAll()
  const before = receiver.hits.length
  await register(`${receiver.url}/fo/token-bearer`, 'bearer', BEARER_SECRET, true)
  await register(`${receiver.url}/fo/token-stwh`, 'standard-webhooks', SW_SECRET, true)

  const { id } = await ingestHttpAsk(fixture, receiver.url, {
    resumeUrl: undefined,
    cb_auth_token: PER_REQUEST_TOKEN,
  })
  assert.equal(await decide(id), 'decided')

  const hits = receiver.hits.slice(before)
  const bearerHit = hitsForPath(hits, '/fo/token-bearer')[0]!
  const stwhHit = hitsForPath(hits, '/fo/token-stwh')[0]!
  assert.equal(bearerHit.headers['authorization'], `Bearer ${BEARER_SECRET}`, 'the registered secret owns the bearer')
  assert.notEqual(bearerHit.headers['authorization'], `Bearer ${PER_REQUEST_TOKEN}`)
  assert.equal(stwhHit.headers['authorization'], undefined, 'signature modes send no Authorization at all')
  for (const hit of [bearerHit, stwhHit]) {
    for (const value of Object.values(hit.headers)) {
      assert.ok(!value.includes(PER_REQUEST_TOKEN), 'the per-request token appears in no fan-out header')
    }
    assert.ok(!hit.rawBody.includes(PER_REQUEST_TOKEN), 'the per-request token appears nowhere in the body')
  }
  await unregisterAll()
})

test('an ask WITH callback_url is delivered to that URL alone, never fanned out to opted-in registrations', async () => {
  await unregisterAll()
  const before = receiver.hits.length
  const exactUrl = `${receiver.url}/fo/exact`
  await register(exactUrl, 'bearer', EXACT_ROW_SECRET, false)
  await register(`${receiver.url}/fo/other-opted-in`, 'bearer', BEARER_SECRET, true)

  const { id } = await ingestHttpAsk(fixture, receiver.url, { resumeUrl: exactUrl })
  assert.equal(await decide(id), 'decided')

  const hits = receiver.hits.slice(before)
  assert.deepEqual(
    ['/fo/exact', '/fo/other-opted-in'].map((p) => [p, hitsForPath(hits, p).length]),
    [
      ['/fo/exact', 1],
      ['/fo/other-opted-in', 0],
    ],
    'the explicit callback_url is the only destination; opt-in never fans out from it',
  )
  assert.equal(
    hitsForPath(hits, '/fo/exact')[0]!.headers['authorization'],
    `Bearer ${EXACT_ROW_SECRET}`,
    'the matched registration still authenticates the exact-match delivery',
  )
  await unregisterAll()
})

test('expiry, reviewer cancel, requester cancel, and an ignored ask send nothing to opted-in registrations', async () => {
  await unregisterAll()
  const quiet = await startCapturingReceiver()
  try {
    await register(`${quiet.url}/hook`, 'bearer', BEARER_SECRET, true)

    // Every ask opts into lifecycle events too — the opt-in covers decisions
    // only, so a no-callback ask must still produce zero POSTs.
    const expiring = await ingestHttpAsk(fixture, quiet.url, {
      resumeUrl: undefined,
      lifecycleEvents: ALL_LIFECYCLE,
    })
    await fixture.db
      .update(approvals)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(approvals.id, expiring.id))
    const sweep = await expireOverdueApprovals()
    assert.ok(sweep.expired >= 1, 'the sweep settled the past-deadline row')

    const reviewerCancelled = await ingestHttpAsk(fixture, quiet.url, {
      resumeUrl: undefined,
      lifecycleEvents: ALL_LIFECYCLE,
    })
    await cancelApproval({
      approvalId: reviewerCancelled.id,
      actorUserId: fixture.reviewerId,
      workspaceId: fixture.workspaceId,
    })

    const requesterCancelled = await ingestHttpAsk(fixture, quiet.url, {
      resumeUrl: undefined,
      lifecycleEvents: ALL_LIFECYCLE,
    })
    const cancelled = await cancelApprovalAsRequester({ apiKey: fixture.apiKey, approvalId: requesterCancelled.id })
    assert.ok(!('error' in cancelled), `requester cancel should succeed: ${'error' in cancelled ? cancelled.error : ''}`)

    const ignored = await ingestHttpAsk(fixture, quiet.url, {
      resumeUrl: undefined,
      lifecycleEvents: ALL_LIFECYCLE,
      allowedActions: { accept: true, reject: true, ignore: true },
    })
    const ignoredResult = await decideApproval({
      approvalId: ignored.id,
      actorUserId: fixture.reviewerId,
      payload: { decision: 'ignore' },
      workspaceId: fixture.workspaceId,
    })
    assert.ok(!('error' in ignoredResult), `ignore should succeed: ${'error' in ignoredResult ? ignoredResult.error : ''}`)

    assert.equal(quiet.hits.length, 0, 'no POST of any kind reaches an opted-in registration without a decision')
  } finally {
    await quiet.close()
    await unregisterAll()
  }
})

test('a failing receiver drives failed_resume and callbackDelivery failed while healthy ones deliver; the retry re-sends with one event id and reads back to none', async () => {
  await unregisterAll()
  const good = await startCapturingReceiver()
  const bad = await startCapturingReceiver()
  try {
    bad.setMode('fail')
    await register(`${good.url}/hook`, 'bearer', BEARER_SECRET, true)
    await register(`${bad.url}/hook`, 'bearer', 'sk_live_fanout_failing_0123456789abc', true)

    const { id } = await ingestHttpAsk(fixture, good.url, { resumeUrl: undefined })
    const status = await decide(id)
    assert.equal(status, 'failed_resume', 'a failed fan-out delivery fails the resume like any other')
    assert.equal(good.hits.length, 1, 'one unreachable receiver does not skip the healthy one')
    assert.ok(bad.hits.length >= 1, 'the failing receiver was still attempted')

    const failedRead = await readRest(id)
    assert.equal(failedRead['status'], 'failed_resume')
    assert.equal(failedRead['callbackDelivery'], 'failed', 'the failed fan-out delivery reads as failed, not none')

    bad.setMode('ok')
    const retry = await retryResume({ approvalId: id, workspaceId: fixture.workspaceId })
    assert.ok(!('error' in retry), `retryResume should succeed: ${'error' in retry ? retry.error : ''}`)
    assert.equal(good.hits.length, 2, 'the retry re-sends to every opted-in receiver, not only the failed one')
    assert.ok(bad.hits.length >= 2, 'the retry reached the recovered receiver')

    const goodEventIds = good.hits.map((hit) => hit.headers['x-hitly-event-id'])
    assert.equal(goodEventIds[0], goodEventIds[1], 'the retry reuses the same x-hitly-event-id')
    assert.equal(good.hits[0]!.body['event_id'], good.hits[1]!.body['event_id'], 'and the same body event_id')
    assert.equal(bad.hits[0]!.headers['x-hitly-event-id'], goodEventIds[0], 'every receiver sees one logical event id')

    const afterRetry = await readRest(id)
    assert.equal(afterRetry['status'], 'decided')
    assert.equal(afterRetry['callbackDelivery'], 'none', 'the requester still never had a callback of its own')
  } finally {
    await good.close()
    await bad.close()
    await unregisterAll()
  }
})

test('a successful fan-out reads callbackDelivery none, exactly like a no-callback ask with no opt-in', async () => {
  await unregisterAll()
  const before = receiver.hits.length
  await register(`${receiver.url}/fo/success`, 'bearer', BEARER_SECRET, true)
  const opted = await decideNoCallbackAsk()
  assert.equal(opted.status, 'decided')
  assert.equal(hitsForPath(receiver.hits.slice(before), '/fo/success').length, 1)
  assert.equal((await readRest(opted.id))['callbackDelivery'], 'none', 'fan-out success does not claim a requester callback')

  await unregisterAll()
  const quietBefore = receiver.hits.length
  const plain = await decideNoCallbackAsk()
  assert.equal(plain.status, 'decided')
  assert.equal(receiver.hits.length, quietBefore, 'with no opt-in the ask makes zero outbound calls')
  assert.equal((await readRest(plain.id))['callbackDelivery'], 'none')
})
