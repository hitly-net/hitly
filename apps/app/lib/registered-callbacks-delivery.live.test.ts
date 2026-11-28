/**
 * Issue #222, end to end: an ask whose callback_url exactly matches a URL
 * registered in Project settings → Callbacks is delivered with that
 * registration's auth, with no per-request secret, through the REAL decide
 * path (decideApproval -> plugin resume -> deliverHttpCallback) against a real
 * receiver. Each mode is verified receiver-side with the public spec verifier,
 * and the secret is swept out of every stored projection.
 *
 * Run with: DATABASE_URL=... HITLY_ENCRYPTION_KEK=... yarn workspace @hitly/app test
 */

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { approvals, projectEvents, projects } from '@hitly/db/schema'
import {
  containsSecretValue,
  verifyHubSignature256,
  verifyHttpSignature,
  verifyStandardWebhookSignature,
  type SigningKeyEntry,
} from '@hitly/plugin-http'
import { decideApproval } from './approvals'
import { addRegisteredCallback, removeRegisteredCallback, updateRegisteredCallback } from './registered-callbacks'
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

const BEARER_SECRET = 'sk_live_registered_bearer_0123456789abcdef'
// The Standard Webhooks secret is base64 after the prefix, 32 decoded bytes.
const SW_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILBoZOmcl7kmhqg0bz+XVZY8='
const HUB_SECRET = "It's a Secret to Everybody"
const PER_REQUEST_TOKEN = 'cb_tok_per_request_9f3a1c'

let fixture: M0hFixture
let other: M0hFixture
let receiver: CapturingReceiver

before(async () => {
  fixture = await createM0hFixture()
  other = await createM0hFixture()
  receiver = await startCapturingReceiver()
})

after(async () => {
  await receiver?.close()
  if (fixture) await closeM0hFixture(fixture)
  if (other) await closeM0hFixture(other)
})

/** The registered URL has to equal the ask's callback_url byte for byte. */
function callbackUrl(path: string): string {
  return `${receiver.url}${path}`
}

async function register(
  projectId: string,
  workspaceId: string,
  url: string,
  authMode: 'bearer' | 'standard-webhooks' | 'hub-signature-256',
  secret: string,
): Promise<void> {
  const result = await withTenant(workspaceId, () => addRegisteredCallback(projectId, { url, authMode, secret }))
  if ('error' in result) throw new Error(`register failed: ${result.error}`)
}

async function unregisterAll(): Promise<void> {
  const rows = await fixture.db
    .select({ credentials: projects.credentials })
    .from(projects)
    .where(eq(projects.id, fixture.projectId))
    .limit(1)
  const credentials = (await decodeTenantJson(fixture.workspaceId, rows[0]!.credentials)) as Record<string, unknown>
  const bag = Array.isArray(credentials.registeredCallbacks) ? (credentials.registeredCallbacks as Array<{ id: string }>) : []
  for (const entry of bag) {
    await withTenant(fixture.workspaceId, () => removeRegisteredCallback(fixture.projectId, entry.id))
  }
}

async function decide(approvalId: string) {
  const decided = await decideApproval({
    approvalId,
    actorUserId: fixture.reviewerId,
    payload: { decision: 'accept' },
    workspaceId: fixture.workspaceId,
  })
  if ('error' in decided) throw new Error(`decide failed: ${decided.error}`)
  return decided
}

/** One fresh ask -> (optionally) per-request token -> decide -> the POST it produced. */
async function deliver(
  path: string,
  opts: { cbAuthToken?: string } = {},
): Promise<{ hit: CapturedHit; approvalId: string; status: string }> {
  const url = callbackUrl(path)
  const body: Record<string, unknown> = { resumeUrl: url }
  if (opts.cbAuthToken) body.cb_auth_token = opts.cbAuthToken
  const { id } = await ingestHttpAsk(fixture, receiver.url, body)
  const before = receiver.hits.length
  const decided = await decide(id)
  assert.equal(decided.status, 'decided', 'registered auth must not fail the resume')
  const hits = receiver.hits.slice(before)
  assert.equal(hits.length, 1, 'exactly one POST for the decision')
  return { hit: hits[0]!, approvalId: id, status: decided.status }
}

function assertHitlyHeadersStillSent(hit: CapturedHit): void {
  // The issue requires the existing x-hitly-* headers to keep arriving so
  // receivers built against the first-party scheme are unaffected.
  assert.ok(hit.headers['x-hitly-event-id'], 'event id still sent')
  assert.ok(hit.headers['x-hitly-timestamp'], 'timestamp still sent')
  assert.ok(hit.headers['x-hitly-signature'], 'first-party signature still sent')
  assert.ok(hit.headers['x-hitly-key-id'], 'key id still sent')
}

test('registered Bearer callback: the POST carries Authorization: Bearer <registered secret>', async () => {
  await unregisterAll()
  const path = '/bearer'
  await register(fixture.projectId, fixture.workspaceId, callbackUrl(path), 'bearer', BEARER_SECRET)
  const { hit } = await deliver(path)

  assert.equal(hit.headers['authorization'], `Bearer ${BEARER_SECRET}`)
  assert.ok(!hit.headers['webhook-signature'], 'bearer mode adds no signature scheme')
  assert.ok(!hit.headers['x-hub-signature-256'], 'bearer mode adds no hub signature')
  assertHitlyHeadersStillSent(hit)
  await unregisterAll()
})

test('registered Standard Webhooks callback: the POST verifies with the spec verifier', async () => {
  await unregisterAll()
  const path = '/standard-webhooks'
  await register(fixture.projectId, fixture.workspaceId, callbackUrl(path), 'standard-webhooks', SW_SECRET)
  const { hit } = await deliver(path)

  assert.equal(hit.headers['webhook-id'], hit.headers['x-hitly-event-id'], 'one dedupe key for the delivery')
  assert.match(hit.headers['webhook-signature'] ?? '', /^v1,[A-Za-z0-9+/=]+$/)
  assert.equal(hit.headers['authorization'], undefined, 'signature modes send no bearer')
  const verified = verifyStandardWebhookSignature({
    secret: SW_SECRET,
    rawBody: hit.rawBody,
    webhookIdHeader: hit.headers['webhook-id'],
    timestampHeader: hit.headers['webhook-timestamp'],
    signatureHeader: hit.headers['webhook-signature'],
  })
  assert.equal(verified.ok, true, `receiver verifies: ${'reason' in verified ? verified.reason : ''}`)
  // Tampering the body must break verification (the signature covers the bytes).
  const tampered = verifyStandardWebhookSignature({
    secret: SW_SECRET,
    rawBody: `${hit.rawBody} `,
    webhookIdHeader: hit.headers['webhook-id'],
    timestampHeader: hit.headers['webhook-timestamp'],
    signatureHeader: hit.headers['webhook-signature'],
  })
  assert.equal(tampered.ok, false, 'a byte of drift fails verification')
  assertHitlyHeadersStillSent(hit)
  await unregisterAll()
})

test('registered X-Hub-Signature-256 callback: the POST verifies with the GitHub scheme', async () => {
  await unregisterAll()
  const path = '/hub'
  await register(fixture.projectId, fixture.workspaceId, callbackUrl(path), 'hub-signature-256', HUB_SECRET)
  const { hit } = await deliver(path)

  assert.match(hit.headers['x-hub-signature-256'] ?? '', /^sha256=[0-9a-f]{64}$/)
  assert.equal(hit.headers['authorization'], undefined, 'signature modes send no bearer')
  assert.deepEqual(verifyHubSignature256({ secret: HUB_SECRET, rawBody: hit.rawBody, signatureHeader: hit.headers['x-hub-signature-256'] }), { ok: true })
  assert.equal(
    verifyHubSignature256({ secret: HUB_SECRET, rawBody: hit.rawBody + 'x', signatureHeader: hit.headers['x-hub-signature-256'] }).ok,
    false,
    'a byte of drift fails verification',
  )
  assertHitlyHeadersStillSent(hit)
  await unregisterAll()
})

test('the first-party x-hitly signature still verifies against the webhook key registry', async () => {
  await unregisterAll()
  const path = '/both-schemes'
  await register(fixture.projectId, fixture.workspaceId, callbackUrl(path), 'standard-webhooks', SW_SECRET)
  const { hit } = await deliver(path)

  const rows = await fixture.db
    .select({ credentials: projects.credentials })
    .from(projects)
    .where(eq(projects.id, fixture.projectId))
    .limit(1)
  const credentials = (await decodeTenantJson(fixture.workspaceId, rows[0]!.credentials)) as Record<string, unknown>
  const keys = credentials.webhookSigningSecrets as SigningKeyEntry[]
  assert.equal(
    verifyHttpSignature({
      keys,
      rawBody: hit.rawBody,
      timestampHeader: hit.headers['x-hitly-timestamp'],
      signatureHeader: hit.headers['x-hitly-signature'],
      keyIdHeader: hit.headers['x-hitly-key-id'],
    }).ok,
    true,
    'a first-party receiver is unaffected by the registered scheme',
  )
  await unregisterAll()
})

test('an unregistered URL with no cb_auth_token is delivered unauthenticated, as today', async () => {
  await unregisterAll()
  const path = '/unregistered'
  const { hit, status } = await deliver(path)

  assert.equal(status, 'decided')
  assert.equal(hit.headers['authorization'], undefined, 'no bearer invented from thin air')
  assert.equal(hit.headers['webhook-signature'], undefined)
  assert.equal(hit.headers['webhook-id'], undefined)
  assert.equal(hit.headers['x-hub-signature-256'], undefined)
  assert.ok(hit.headers['x-hitly-event-id'], 'still a first-party callback')
})

test('a per-request cb_auth_token still owns the authorization header', async () => {
  await unregisterAll()
  const path = '/precedence'
  await register(fixture.projectId, fixture.workspaceId, callbackUrl(path), 'bearer', BEARER_SECRET)
  const { hit } = await deliver(path, { cbAuthToken: PER_REQUEST_TOKEN })

  assert.equal(hit.headers['authorization'], `Bearer ${PER_REQUEST_TOKEN}`, 'the ask-level token wins')
  assert.notEqual(hit.headers['authorization'], `Bearer ${BEARER_SECRET}`)
  await unregisterAll()
})

test('a callback registered after the ask was created is still honoured (delivery-time matching)', async () => {
  await unregisterAll()
  const path = '/late-registration'
  const url = callbackUrl(path)
  const { id } = await ingestHttpAsk(fixture, receiver.url, { resumeUrl: url })
  await register(fixture.projectId, fixture.workspaceId, url, 'bearer', BEARER_SECRET)
  const before = receiver.hits.length
  const decided = await decide(id)
  assert.equal(decided.status, 'decided')
  const hit = receiver.hits[before]!
  assert.equal(hit.headers['authorization'], `Bearer ${BEARER_SECRET}`)
  await unregisterAll()
})

test('a URL registered on a different project is not used', async () => {
  await unregisterAll()
  const path = '/cross-project'
  const url = callbackUrl(path)
  await register(other.projectId, other.workspaceId, url, 'bearer', BEARER_SECRET)
  const { hit } = await deliver(path)

  assert.equal(hit.headers['authorization'], undefined, 'registrations do not cross the project boundary')
})

test('rotating a secret changes what the receiver can verify, immediately', async () => {
  await unregisterAll()
  const path = '/rotation'
  const url = callbackUrl(path)
  await register(fixture.projectId, fixture.workspaceId, url, 'hub-signature-256', HUB_SECRET)
  const first = await deliver(path)
  assert.deepEqual(
    verifyHubSignature256({ secret: HUB_SECRET, rawBody: first.hit.rawBody, signatureHeader: first.hit.headers['x-hub-signature-256'] }),
    { ok: true },
  )

  const rotated = 'a-rotated-hub-secret-value-0123456789ab'
  const listed = await withTenant(fixture.workspaceId, async () => {
    const rows = await fixture.db
      .select({ credentials: projects.credentials })
      .from(projects)
      .where(eq(projects.id, fixture.projectId))
      .limit(1)
    const credentials = (await decodeTenantJson(fixture.workspaceId, rows[0]!.credentials)) as Record<string, unknown>
    const bag = credentials.registeredCallbacks as Array<{ id: string; url: string }>
    return bag.find((entry) => entry.url === url)!.id
  })
  const updated = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, listed, { secret: rotated }),
  )
  if ('error' in updated) throw new Error(`rotate failed: ${updated.error}`)

  const second = await deliver(path)
  assert.deepEqual(
    verifyHubSignature256({ secret: rotated, rawBody: second.hit.rawBody, signatureHeader: second.hit.headers['x-hub-signature-256'] }),
    { ok: true },
    'new deliveries use the rotated secret',
  )
  assert.equal(
    verifyHubSignature256({ secret: HUB_SECRET, rawBody: second.hit.rawBody, signatureHeader: second.hit.headers['x-hub-signature-256'] }).ok,
    false,
    'the retired secret verifies nothing',
  )
  await unregisterAll()
})

test('the registered secret appears in no stored projection, log line, or resume response', async () => {
  await unregisterAll()
  const path = '/leak-sweep'
  const url = callbackUrl(path)
  await register(fixture.projectId, fixture.workspaceId, url, 'bearer', BEARER_SECRET)
  const { hit, approvalId } = await deliver(path)
  assert.equal(hit.headers['authorization'], `Bearer ${BEARER_SECRET}`, 'the delivery itself is authenticated')

  const rows = await fixture.db
    .select()
    .from(approvals)
    .where(eq(approvals.id, approvalId))
    .limit(1)
  const approval = rows[0]!
  const origin = await decodeTenantJson(fixture.workspaceId, approval.origin)
  const envelope = await decodeTenantJson(fixture.workspaceId, approval.envelope)
  assert.equal(
    containsSecretValue({ origin, envelope, stored: { origin: approval.origin, envelope: approval.envelope } }, BEARER_SECRET),
    false,
    'the approval row never carries the registered secret',
  )

  const events = await fixture.db
    .select({ message: projectEvents.message, payload: projectEvents.payload })
    .from(projectEvents)
    .where(eq(projectEvents.approvalId, approvalId))
  assert.ok(events.length > 0, 'the decision wrote project events to sweep')
  assert.equal(containsSecretValue(events, BEARER_SECRET), false, 'no log line echoes the secret')

  const configEvents = await fixture.db
    .select({ message: projectEvents.message, payload: projectEvents.payload })
    .from(projectEvents)
    .where(eq(projectEvents.type, 'config'))
  assert.equal(containsSecretValue(configEvents, BEARER_SECRET), false, 'the registration audit line is fingerprint-only')

  // The credentials bag holds exactly one copy of the secret, and only there.
  const projectRows = await fixture.db
    .select({ credentials: projects.credentials })
    .from(projects)
    .where(eq(projects.id, fixture.projectId))
    .limit(1)
  const credentials = (await decodeTenantJson(fixture.workspaceId, projectRows[0]!.credentials)) as Record<string, unknown>
  assert.equal(containsSecretValue(credentials, BEARER_SECRET), true, 'stored where it belongs')
  await unregisterAll()
})
