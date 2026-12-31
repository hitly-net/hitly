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
import { projects, projectEvents } from '@hitly/db/schema'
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

function add(input: { url?: string; authMode?: string; secret?: string; receive?: boolean } = {}) {
  return withTenant(fixture.workspaceId, () =>
    addRegisteredCallback(fixture.projectId, {
      url: input.url ?? URL_OK,
      authMode: input.authMode ?? 'bearer',
      secret: input.secret ?? SECRET,
      ...(input.receive === undefined ? {} : { receiveDecisionsWithoutCallbackUrl: input.receive }),
    }),
  )
}

function assertPublicShape(row: RegisteredCallbackPublic) {
  assert.deepEqual(Object.keys(row).sort(), [
    'authMode',
    'createdAt',
    'fingerprint',
    'id',
    'receiveDecisionsWithoutCallbackUrl',
    'updatedAt',
    'url',
  ])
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

  // Editing a URL onto another registered URL is a duplicate (S6: the edit
  // must carry its own secret, so one is supplied here).
  const clash = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, targetId, {
      url: 'https://hooks.example.com/other',
      secret: ROTATED_SECRET,
    }),
  )
  assert.ok('error' in clash && /already exists/.test(clash.error))

  // Unknown rows and unknown modes are refused.
  const missing = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, 'cb_nope', { secret: SECRET }),
  )
  assert.ok('error' in missing && /not found/.test(missing.error))
  const badMode = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, targetId, { authMode: 'magic' as never, secret: SECRET }),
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

test('changing URL or auth mode requires a new secret (S6)', async () => {
  await clearRegistry()
  const added = await add({ authMode: 'bearer' })
  assert.ok('ok' in added && added.ok)
  const id = added.callback.id

  // Re-pointing the URL with the stored credential must not be possible.
  const rePointed = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, id, { url: 'https://new-receiver.example.com/hook' }),
  )
  assert.ok('error' in rePointed, 'URL change without a secret is refused')
  assert.match((rePointed as { error: string }).error, /requires a new secret/)

  // Nor switching scheme: a bearer credential is not a webhook secret.
  const reModeled = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, id, { authMode: 'standard-webhooks' }),
  )
  assert.ok('error' in reModeled, 'auth-mode change without a secret is refused')
  assert.match((reModeled as { error: string }).error, /requires a new secret/)

  // Both refusals left the row untouched — still the original URL, mode, secret.
  const untouched = parseStoredRegisteredCallbacks(await storedCredentials()).find((e) => e.id === id)!
  assert.equal(untouched.url, URL_OK)
  assert.equal(untouched.authMode, 'bearer')
  assert.equal(untouched.secret, SECRET)

  // With a secret supplied, the change goes through and the OLD credential is
  // not carried over to the new endpoint.
  const changed = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, id, {
      url: 'https://new-receiver.example.com/hook',
      secret: 'sk_live_for_the_new_endpoint_0123456789',
    }),
  )
  assert.ok('ok' in changed && changed.ok, `URL change with a secret succeeds: ${'error' in changed ? changed.error : ''}`)
  const moved = parseStoredRegisteredCallbacks(await storedCredentials()).find((e) => e.id === id)!
  assert.equal(moved.url, 'https://new-receiver.example.com/hook')
  assert.equal(moved.secret, 'sk_live_for_the_new_endpoint_0123456789')
  assert.notEqual(String(moved.secret), String(SECRET), 'the previous endpoint secret was not inherited')

  // A no-op patch (same URL, only whitespace differs) is still allowed without
  // a secret — it re-points nothing.
  const noop = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, id, { url: '  https://new-receiver.example.com/hook  ' }),
  )
  assert.ok('ok' in noop && noop.ok, `no-op URL patch is accepted: ${'error' in noop ? noop.error : ''}`)
})

test('secrets with newlines, control characters or non-ASCII are rejected at save time (S7)', async () => {
  await clearRegistry()
  const cases: Array<[string, string]> = [
    ['embedded newline (header-splitting shape)', 'line1\nAuthorization: Bearer evil'],
    ['tab', 'tab\there_and_it_is_long_enough'],
    ['null byte', `nul\u0000${SECRET}`],
    ['carriage return', `oops\r${SECRET}`],
    ['non-ASCII letters', 'café_secret_value_long_enough'],
    ['non-ASCII symbol', 'secret_with_emoji_🔥_long_enough'],
    ['full-width digit', 'full_width_１２３４５６_long_enough'],
  ]
  for (const [label, secret] of cases) {
    const result = await add({ url: `https://hooks.example.com/s7/${encodeURIComponent(label)}`, secret })
    assert.ok('error' in result, `${label} rejected`)
    assert.match((result as { error: string }).error, /printable ASCII/, label)
  }
  assert.equal(listRegisteredCallbacks(await storedCredentials()).length, 0, 'none of them were stored')

  // Paste artifacts around the value are tolerated — only characters INSIDE
  // the secret are a problem.
  const pasted = await add({ secret: `  \t${SECRET}\n ` })
  assert.ok('ok' in pasted && pasted.ok, `surrounding whitespace trimmed: ${'error' in pasted ? pasted.error : ''}`)
  assert.equal(parseStoredRegisteredCallbacks(await storedCredentials())[0]!.secret, SECRET)

  // Rotating onto such a secret is refused too.
  const added = await add({ url: 'https://hooks.example.com/s7/rotate-target' })
  assert.ok('ok' in added && added.ok)
  const rotated = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, added.callback.id, { secret: `${SECRET}\nbroken` }),
  )
  assert.ok('error' in rotated && /printable ASCII/.test(rotated.error), 'rotation enforces the same rule')

  // Ordinary secrets — including the documented GitHub one with spaces and
  // punctuation — still pass.
  assert.ok('ok' in validateRegisteredCallback({ url: URL_OK, authMode: 'bearer', secret: "It's a Secret to Everybody" }))
  assert.ok(
    'ok' in
      validateRegisteredCallback({ url: URL_OK, authMode: 'standard-webhooks', secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILBoZOmcl7kmhqg0bz+XVZY8=' }),
  )
})

test('display and event log never carry a token embedded in the URL (S8)', async () => {
  await clearRegistry()
  const urlWithToken = 'https://hooks.example.com/hitly?token=super_secret_query_token_9137&user=ops'
  const added = await add({ url: urlWithToken })
  assert.ok('ok' in added && added.ok, `add succeeded: ${'error' in added ? added.error : ''}`)

  // Matching still needs the real URL, so it is what stays stored...
  const stored = parseStoredRegisteredCallbacks(await storedCredentials())[0]
  assert.ok(stored)
  assert.equal(stored.url, urlWithToken)

  // ...while every read shows the redacted form.
  const token = 'super_secret_query_token_9137'
  for (const row of [...listRegisteredCallbacks(await storedCredentials()), added.callback]) {
    assert.equal(row.url, 'https://hooks.example.com/hitly?***', 'query collapsed, path preserved')
    assert.equal(row.url.includes(token), false)
    assert.equal(JSON.stringify(row).includes(token), false)
  }

  // The audit trail is redacted as well.
  const events = await fixture.db
    .select()
    .from(projectEvents)
    .where(eq(projectEvents.projectId, fixture.projectId))
    .orderBy(projectEvents.createdAt)
  const relevant = events.filter((event) => String(event.message ?? '').includes('Registered callback'))
  assert.ok(relevant.length >= 1, 'add was logged')
  for (const event of relevant) {
    const raw = JSON.stringify({ message: event.message, payload: event.payload })
    assert.equal(raw.includes(token), false, 'the event log never carries the embedded token')
    assert.equal(raw.includes(urlWithToken), false)
  }
  // The log is still actionable: the last add names the redacted URL.
  const adds = events.filter((event) => /^Registered callback added:/.test(String(event.message ?? '')))
  assert.match(String(adds[adds.length - 1]!.message), /hooks\.example\.com\/hitly\?\*\*\*/)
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

// per-callback opt-in to receive decisions for asks created
// without a callback_url. Fail-closed everywhere: only a stored literal true
// means on; anything else (absent, null, strings, garbage rows) is off.
test('the no-callback_url opt-in is fail-closed through storage', async () => {
  await clearRegistry()

  // Adds: on stores the flag, off/omitted store nothing.
  const on = await add({ url: 'https://hooks.example.com/optin/on', receive: true })
  assert.ok('ok' in on && on.ok)
  assert.equal(on.callback.receiveDecisionsWithoutCallbackUrl, true)
  const off = await add({ url: 'https://hooks.example.com/optin/off', receive: false })
  assert.ok('ok' in off && off.ok)
  assert.equal(off.callback.receiveDecisionsWithoutCallbackUrl, false)
  const omitted = await add({ url: 'https://hooks.example.com/optin/omitted' })
  assert.ok('ok' in omitted && omitted.ok)
  assert.equal(omitted.callback.receiveDecisionsWithoutCallbackUrl, false)

  const bag = (await storedCredentials())[REGISTERED_CALLBACKS_KEY] as Array<Record<string, unknown>>
  assert.equal(bag.find((r) => r.url === 'https://hooks.example.com/optin/on')!.receiveDecisionsWithoutCallbackUrl, true)
  assert.equal(
    Object.prototype.hasOwnProperty.call(bag.find((r) => r.url === 'https://hooks.example.com/optin/off')!, 'receiveDecisionsWithoutCallbackUrl'),
    false,
    'off is stored as absent, not false',
  )
  assert.equal(
    Object.prototype.hasOwnProperty.call(bag.find((r) => r.url === 'https://hooks.example.com/optin/omitted')!, 'receiveDecisionsWithoutCallbackUrl'),
    false,
  )

  // Toggling is not a credential change: no secret, no rotation, other rows
  // and the rest of this row untouched.
  const before = parseStoredRegisteredCallbacks(await storedCredentials()).find((e) => e.id === off.callback.id)!
  const toggledOn = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, off.callback.id, { receiveDecisionsWithoutCallbackUrl: true }),
  )
  assert.ok('ok' in toggledOn && toggledOn.ok, `toggle on: ${'error' in toggledOn ? toggledOn.error : ''}`)
  assert.equal((toggledOn as { callback: RegisteredCallbackPublic }).callback.receiveDecisionsWithoutCallbackUrl, true)
  let after = parseStoredRegisteredCallbacks(await storedCredentials()).find((e) => e.id === off.callback.id)!
  assert.equal(after.secret, before.secret, 'toggling does not rotate the secret')
  assert.equal(after.url, before.url)
  assert.equal(after.authMode, before.authMode)

  const toggledOff = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, off.callback.id, { receiveDecisionsWithoutCallbackUrl: false }),
  )
  assert.ok('ok' in toggledOff && toggledOff.ok)
  after = parseStoredRegisteredCallbacks(await storedCredentials()).find((e) => e.id === off.callback.id)!
  assert.equal(
    Object.prototype.hasOwnProperty.call(after, 'receiveDecisionsWithoutCallbackUrl'),
    false,
    'toggling off stores absent again',
  )

  // A toggle-only patch never trips the S6 "URL/auth change needs a secret" rule.
  const stillFine = await withTenant(fixture.workspaceId, () =>
    updateRegisteredCallback(fixture.projectId, on.callback.id, { receiveDecisionsWithoutCallbackUrl: false }),
  )
  assert.ok('ok' in stillFine && stillFine.ok, 'no secret demanded for a preference-only patch')

  // Legacy and junk values parse as off.
  const legacy = {
    [REGISTERED_CALLBACKS_KEY]: [
      { id: 'cb_legacy', url: 'https://hooks.example.com/optin/legacy', authMode: 'bearer', secret: SECRET, createdAt: 1, updatedAt: 1 },
      { id: 'cb_null', url: 'https://hooks.example.com/optin/null', authMode: 'bearer', secret: SECRET, createdAt: 1, updatedAt: 1, receiveDecisionsWithoutCallbackUrl: null },
      { id: 'cb_str', url: 'https://hooks.example.com/optin/str', authMode: 'bearer', secret: SECRET, createdAt: 1, updatedAt: 1, receiveDecisionsWithoutCallbackUrl: 'true' },
      { id: 'cb_on', url: 'https://hooks.example.com/optin/true', authMode: 'bearer', secret: SECRET, createdAt: 1, updatedAt: 1, receiveDecisionsWithoutCallbackUrl: true },
    ],
  }
  const parsed = parseStoredRegisteredCallbacks(legacy)
  assert.deepEqual(
    parsed.map((e) => [e.id, e.receiveDecisionsWithoutCallbackUrl === true]),
    [
      ['cb_legacy', false],
      ['cb_null', false],
      ['cb_str', false],
      ['cb_on', true],
    ],
  )
  assert.deepEqual(
    listRegisteredCallbacks(legacy).map((row) => [row.id, row.receiveDecisionsWithoutCallbackUrl]),
    [
      ['cb_legacy', false],
      ['cb_null', false],
      ['cb_str', false],
      ['cb_on', true],
    ],
  )

  // The toggle is auditable, and the audit event never carries the secret.
  const audit = await fixture.db
    .select({ message: projectEvents.message, payload: projectEvents.payload })
    .from(projectEvents)
    .where(eq(projectEvents.projectId, fixture.projectId))
  const toggleEvents = audit.filter((row) => String(row.message).includes('Registered callback updated'))
  assert.ok(toggleEvents.length >= 1, 'the toggle wrote an audit event')
  for (const row of toggleEvents) {
    assert.ok(!JSON.stringify(row).includes(SECRET), 'the audit event never carries the stored secret')
  }
})

// Defense in depth behind the route and action guards: a runtime non-boolean
// (a caller that skipped the REST/type checks) can never flip an entry on.
test('a non-boolean opt-in never turns an entry on (runtime junk is rejected, not coerced)', async () => {
  await clearRegistry()
  const base = await add({ url: 'https://hooks.example.com/junk/target' })
  assert.ok('ok' in base && base.ok)

  for (const junk of ['true', 'yes', 1, 0, {}, [], null]) {
    const result = await withTenant(fixture.workspaceId, () =>
      updateRegisteredCallback(fixture.projectId, base.callback.id, {
        receiveDecisionsWithoutCallbackUrl: junk as unknown as boolean,
      }),
    )
    assert.ok('error' in result, `junk ${JSON.stringify(junk)} at update is rejected, not coerced`)
  }
  const bag = (await storedCredentials())[REGISTERED_CALLBACKS_KEY] as Array<Record<string, unknown>>
  const row = bag.find((r) => r.url === 'https://hooks.example.com/junk/target')!
  assert.equal(
    Object.prototype.hasOwnProperty.call(row, 'receiveDecisionsWithoutCallbackUrl'),
    false,
    'no junk value ever stored the flag',
  )

  // The add path is equally fail-closed: a truthy non-boolean stores as off.
  const junkAdd = await add({ url: 'https://hooks.example.com/junk/add', receive: 'true' as unknown as boolean })
  assert.ok('ok' in junkAdd && junkAdd.ok)
  assert.equal(junkAdd.callback.receiveDecisionsWithoutCallbackUrl, false)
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
