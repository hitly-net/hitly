/**
 * hitly#222 — operator-registered callbacks (Project settings → Callbacks).
 *
 * Proves the write-only contract on the storage side: the secret lands on the
 * tenant-encrypted projects.credentials bag, no read surface returns it, the
 * config API whitelist still hides it, saveProjectConfig preserves the bag,
 * and validation / rotation / lifecycle / tenant guards behave.
 *
 * Run with: DATABASE_URL=... HITLY_ENCRYPTION_KEK=... yarn workspace @hitly/app test
 */

import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { eq } from 'drizzle-orm'
import { projects } from '@hitly/db/schema'
import { buildStandardWebhookHeaders, verifyStandardWebhookSignature } from '@hitly/plugin-http'
import { publicOriginFields, saveProjectConfig, type ProjectConfigInput } from './project-config'
import {
  addRegisteredCallback,
  listRegisteredCallbacks,
  parseStoredRegisteredCallbacks,
  removeRegisteredCallback,
  updateRegisteredCallback,
  validateRegisteredCallback,
  MAX_REGISTERED_CALLBACKS,
  REGISTERED_CALLBACKS_KEY,
  type RegisteredCallbackPublic,
} from './registered-callbacks'
import { withTenant } from './tenant'
import { decodeTenantJson, encodeTenantJson } from './tenant-crypto'
import { createM0hFixture, closeM0hFixture, type M0hFixture } from './m0h-fixture'

if (!process.env.HITLY_ENCRYPTION_KEK) throw new Error('HITLY_ENCRYPTION_KEK required for tests')
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL required for tests')

const SECRET = 'sk_live_registered_0123456789abcdef'
const ROTATED_SECRET = 'sk_live_rotated_9876543210fedcba'
const SW_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILBoZOmcl7kmhqg0bz+XVZY8='
const URL_OK = 'https://hooks.example.com/hitly'

let fixture: M0hFixture

before(async () => {
  fixture = await createM0hFixture()
})

after(async () => {
  if (fixture) await closeM0hFixture(fixture)
})

async function storedCredentials(): Promise<Record<string, unknown>> {
  const rows = await fixture.db
    .select({ credentials: projects.credentials })
    .from(projects)
    .where(eq(projects.id, fixture.projectId))
    .limit(1)
  assert.ok(rows[0], 'project row exists')
  return (await decodeTenantJson(fixture.workspaceId, rows[0]!.credentials)) as Record<string, unknown>
}

/** Each case owns its own registry state — no ordering between cases. */
async function clearRegistry(): Promise<void> {
  const next = { ...(await storedCredentials()) }
  delete next[REGISTERED_CALLBACKS_KEY]
  await fixture.db
    .update(projects)
    .set({ credentials: await encodeTenantJson(fixture.workspaceId, next) })
    .where(eq(projects.id, fixture.projectId))
}

function configInput(): ProjectConfigInput {
  return {
    name: 'Registered CB Project',
    description: '',
    sla: '',
    baseUrl: '',
    token: '',
    namespace: '',
    taskQueue: '',
    address: '',
    defaultAssigneeUserId: null,
    evidenceSinkType: 'none',
    evidenceSinkUrl: '',
    evidenceSinkAuthHeader: '',
    evidenceSinkHeaders: '',
    evidenceSinkMetadata: '',
    evidenceSinkS3Endpoint: '',
    evidenceSinkS3Region: '',
    evidenceSinkS3Bucket: '',
    evidenceSinkS3AccessKeyId: '',
    evidenceSinkS3SecretAccessKey: '',
    evidenceSinkS3Prefix: '',
    evidenceSinkS3ForcePathStyle: undefined,
  }
}

function add(input: { url?: string; authMode?: string; secret?: string } = {}) {
  return withTenant(fixture.workspaceId, () =>
    addRegisteredCallback(fixture.projectId, {
      url: input.url ?? URL_OK,
      authMode: input.authMode ?? 'bearer',
      secret: input.secret ?? SECRET,
    }),
  )
}

function assertPublicShape(row: RegisteredCallbackPublic) {
  assert.deepEqual(Object.keys(row).sort(), ['authMode', 'createdAt', 'fingerprint', 'id', 'updatedAt', 'url'])
}

test('add stores the secret on the credential bag; every read surface is secret-free', async () => {
  await clearRegistry()
  const added = await add()
  if ('error' in added) throw new Error(`add failed: ${added.error}`)

  const bag = (await storedCredentials())[REGISTERED_CALLBACKS_KEY]
  assert.ok(Array.isArray(bag), 'credentials.registeredCallbacks is an array')
  const stored = bag as Array<Record<string, unknown>>
  assert.equal(stored.length, 1)
  assert.equal(stored[0]!.secret, SECRET, 'the secret is stored (encrypted at rest by the edition codec)')
  assert.match(String(stored[0]!.id), /^cb_[0-9a-f]{12}$/)
  assert.equal(stored[0]!.url, URL_OK)
  assert.equal(stored[0]!.authMode, 'bearer')
  assert.ok(Number(stored[0]!.createdAt) > 0)

  // The public read — and the add() return value — carry no secret at all.
  const listed = listRegisteredCallbacks(await storedCredentials())
  assert.equal(listed.length, 1)
  for (const row of [...listed, added.callback]) {
    assertPublicShape(row)
    assert.equal(JSON.stringify(row).includes(SECRET), false, 'no trace of the secret in any projection')
    assert.equal(row.fingerprint.length, 8, 'a non-reversing fingerprint identifies the stored secret')
  }

  // The same URL with a different secret is a duplicate, not a second row.
  const duplicate = await add({ secret: ROTATED_SECRET })
  assert.ok('error' in duplicate && /already exists/.test(duplicate.error))
  assert.equal(listRegisteredCallbacks(await storedCredentials()).length, 1)
})

test('the config API whitelist still returns only origin fields', async () => {
  await clearRegistry()
  await add()
  const creds = await storedCredentials()
  assert.ok(creds[REGISTERED_CALLBACKS_KEY], 'registry present in credentials')
  const pub = publicOriginFields('http', creds)
  assert.deepEqual(Object.keys(pub).sort(), ['address', 'baseUrl', 'namespace', 'taskQueue'])
  assert.equal(JSON.stringify(pub).includes(SECRET), false)
})

test('saveProjectConfig preserves the registered callback bag', async () => {
  await clearRegistry()
  await add()
  const saved = await withTenant(fixture.workspaceId, () => saveProjectConfig(fixture.projectId, configInput()))
  assert.ok(!('error' in saved), `saveProjectConfig succeeded: ${'error' in saved ? saved.error : ''}`)
  const creds = await storedCredentials()
  const entries = parseStoredRegisteredCallbacks(creds)
  assert.equal(entries.length, 1, 'the registry survived the config form')
  assert.equal(entries[0]!.secret, SECRET)
  assert.equal(typeof creds.resumeSecret, 'string', 'the config form still provisions its own secret')
})

test('save-time validation rejects unusable registrations', async () => {
  await clearRegistry()
  const seed = await add()
  assert.ok('ok' in seed && seed.ok)

  const cases: Array<[string, { url?: string; authMode?: string; secret?: string }, RegExp]> = [
    ['non-https scheme', { url: 'ftp://hooks.example.com/x' }, /https/],
    ['cleartext to a non-loopback host', { url: 'http://hooks.example.com/x' }, /https/],
    ['unparseable URL', { url: 'not a url' }, /valid URL/],
    ['userinfo in URL', { url: 'https://user:pass@hooks.example.com/x' }, /user name/],
    ['missing URL', { url: '  ' }, /required/],
    ['unknown auth mode', { authMode: 'magic' }, /Auth mode/],
    ['empty secret', { secret: '   ' }, /Secret is required/],
    ['short secret', { secret: 'tooshort' }, /at least 16/],
    [
      'non-base64 whsec_ secret for standard-webhooks',
      { authMode: 'standard-webhooks', secret: 'whsec_not!!base64!!_aaaaaaaaaaaaaaaaaaaaaaaa' },
      /Standard Webhooks/,
    ],
    ['duplicate URL', { url: URL_OK }, /already exists/],
  ]
  for (const [label, input, expected] of cases) {
    const result = await add(input)
    assert.ok('error' in result, `${label} rejected`)
    assert.match((result as { error: string }).error, expected, label)
  }
  assert.equal(listRegisteredCallbacks(await storedCredentials()).length, 1, 'no partial writes from rejected adds')

  // Cleartext is accepted only where the destination policy already allows it.
  const devLoopback = validateRegisteredCallback(
    { url: 'http://127.0.0.1:4321/hook', authMode: 'bearer', secret: SECRET },
    { NODE_ENV: 'development' },
  )
  assert.equal('ok' in devLoopback && devLoopback.ok, true, 'development accepts a loopback receiver')
  const prodLoopback = validateRegisteredCallback(
    { url: 'http://127.0.0.1:4321/hook', authMode: 'bearer', secret: SECRET },
    { NODE_ENV: 'production' },
  )
  assert.ok('error' in prodLoopback, 'production refuses cleartext unless the private flag is set')
})

test('a registered standard-webhooks secret is one the receiver can verify', async () => {
  await clearRegistry()
  const added = await add({ authMode: 'standard-webhooks', secret: SW_SECRET })
  assert.ok('ok' in added && added.ok)
  const stored = parseStoredRegisteredCallbacks(await storedCredentials())[0]
  assert.ok(stored)

  // What delivery signs with must be what a reference verifier accepts.
  const headers = buildStandardWebhookHeaders({ secret: stored.secret, webhookId: 'evt_1', rawBody: '{"decision":"accept"}' })
  const verified = verifyStandardWebhookSignature({
    secret: stored.secret,
    rawBody: '{"decision":"accept"}',
    webhookIdHeader: 'evt_1',
    timestampHeader: headers['webhook-timestamp'],
    signatureHeader: headers['webhook-signature'],
  })
  assert.equal(verified.ok, true, 'the stored secret verifies a delivery signature')
  const tampered = verifyStandardWebhookSignature({
    secret: stored.secret,
    rawBody: '{"decision":"deny"}',
    webhookIdHeader: 'evt_1',
    timestampHeader: headers['webhook-timestamp'],
    signatureHeader: headers['webhook-signature'],
  })
  assert.equal(tampered.ok, false)
  assert.equal(tampered.reason, 'bad_signature')
})

test('the registry is capped at MAX_REGISTERED_CALLBACKS', async () => {
  await clearRegistry()
  for (let i = 0; i < MAX_REGISTERED_CALLBACKS; i += 1) {
    const added = await add({ url: `https://hooks.example.com/hook/${i}` })
    assert.ok('ok' in added && added.ok, `row ${i} accepted`)
  }
  assert.equal(listRegisteredCallbacks(await storedCredentials()).length, MAX_REGISTERED_CALLBACKS)
  const over = await add({ url: 'https://hooks.example.com/one-too-many' })
  assert.ok('error' in over && /at most/.test(over.error), 'the cap holds')
  assert.equal(listRegisteredCallbacks(await storedCredentials()).length, MAX_REGISTERED_CALLBACKS)
})

test('rotating a secret replaces it in place; removing deletes the row', async () => {
  await clearRegistry()
  const first = await add()
  assert.ok('ok' in first && first.ok)
  const other = await add({ url: 'https://hooks.example.com/other' })
  assert.ok('ok' in other && other.ok)
  const targetId = first.callback.id

  const updated = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, targetId, { secret: ROTATED_SECRET }),
  )
  if ('error' in updated) throw new Error(`rotate failed: ${updated.error}`)

  const entries = parseStoredRegisteredCallbacks(await storedCredentials())
  assert.equal(entries.length, 2, 'rotation replaces in place — no second entry, no overlap window')
  const rotated = entries.find((e) => e.id === targetId)!
  assert.equal(rotated.secret, ROTATED_SECRET, 'the old secret is gone immediately')
  assert.ok(rotated.updatedAt >= rotated.createdAt)
  assert.equal(updated.callback.fingerprint.length, 8)
  assert.equal(listRegisteredCallbacks(await storedCredentials()).some((row) => row.fingerprint.length !== 8), false)

  // Editing a URL onto another registered URL is a duplicate.
  const clash = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, targetId, { url: 'https://hooks.example.com/other' }),
  )
  assert.ok('error' in clash && /already exists/.test(clash.error))

  // Unknown rows and unknown modes are refused.
  const missing = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, 'cb_nope', { secret: SECRET }),
  )
  assert.ok('error' in missing && /not found/.test(missing.error))
  const badMode = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, targetId, { authMode: 'magic' as never }),
  )
  assert.ok('error' in badMode && /Auth mode/.test(badMode.error))

  const removed = await withTenant(fixture.workspaceId, () => removeRegisteredCallback(fixture.projectId, targetId))
  assert.ok('ok' in removed && removed.ok)
  const after = parseStoredRegisteredCallbacks(await storedCredentials())
  assert.equal(after.length, 1)
  assert.equal(after.some((e) => e.id === targetId), false)
  const again = await withTenant(fixture.workspaceId, () => removeRegisteredCallback(fixture.projectId, targetId))
  assert.ok('error' in again && /not found/.test(again.error))
})

test('malformed registry rows are dropped, not thrown', async () => {
  const poisoned = {
    [REGISTERED_CALLBACKS_KEY]: [
      { id: 'cb_ok', url: 'https://hooks.example.com/good', authMode: 'bearer', secret: SECRET, createdAt: 1, updatedAt: 1 },
      { id: 'cb_bad_mode', url: 'https://hooks.example.com/mode', authMode: 'nope', secret: SECRET },
      { id: '', url: 'https://hooks.example.com/noid', authMode: 'bearer', secret: SECRET },
      { id: 'cb_nosecret', url: 'https://hooks.example.com/nosecret', authMode: 'bearer' },
      'nonsense',
      null,
    ],
  }
  const parsed = parseStoredRegisteredCallbacks(poisoned)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0]!.url, 'https://hooks.example.com/good')
  assert.equal(listRegisteredCallbacks(poisoned)[0]!.url, 'https://hooks.example.com/good')
})

test('archived projects are blocked with the same shape as the config form', async () => {
  await clearRegistry()
  const seed = await add()
  assert.ok('ok' in seed && seed.ok)
  await fixture.db.update(projects).set({ status: 'archived' }).where(eq(projects.id, fixture.projectId))
  try {
    const blockedAdd = await add({ url: 'https://hooks.example.com/late' })
    const blockedSave = await withTenant(fixture.workspaceId, () => saveProjectConfig(fixture.projectId, configInput()))
    assert.ok('error' in blockedAdd && 'code' in blockedAdd && 'status' in blockedAdd)
    assert.ok('error' in blockedSave && 'code' in blockedSave && 'status' in blockedSave)
    assert.deepEqual(
      { error: blockedAdd.error, code: blockedAdd.code, status: blockedAdd.status },
      { error: blockedSave.error, code: blockedSave.code, status: blockedSave.status },
      'the callbacks surface speaks the same lifecycle error as the config form',
    )
    const blockedUpdate = await withTenant(fixture.workspaceId, () =>
      updateRegisteredCallback(fixture.projectId, seed.callback.id, { secret: SECRET }),
    )
    assert.ok('error' in blockedUpdate && blockedUpdate.status === 409)
    const blockedRemove = await withTenant(fixture.workspaceId, () =>
      removeRegisteredCallback(fixture.projectId, seed.callback.id),
    )
    assert.ok('error' in blockedRemove && blockedRemove.status === 409)
    assert.equal(parseStoredRegisteredCallbacks(await storedCredentials())[0]!.secret, SECRET, 'nothing written')
  } finally {
    await fixture.db.update(projects).set({ status: 'live' }).where(eq(projects.id, fixture.projectId))
  }
})

test('mutations are scoped to the tenant workspace', async () => {
  await clearRegistry()
  const seed = await add()
  assert.ok('ok' in seed && seed.ok)
  const other = await createM0hFixture()
  try {
    const foreign = await withTenant(other.workspaceId, () =>
      addRegisteredCallback(fixture.projectId, { url: 'https://hooks.example.com/foreign', authMode: 'bearer', secret: SECRET }),
    )
    assert.ok('error' in foreign && /not found/.test(foreign.error), 'cross-workspace writes are refused')
    const foreignRemove = await withTenant(other.workspaceId, () =>
      removeRegisteredCallback(fixture.projectId, seed.callback.id),
    )
    assert.ok('error' in foreignRemove && /not found/.test(foreignRemove.error))
    assert.equal(listRegisteredCallbacks(await storedCredentials()).length, 1, 'the registry is untouched')
  } finally {
    await closeM0hFixture(other)
  }
})
