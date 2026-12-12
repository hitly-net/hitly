/**
 * Live-DB security pins for the session-authenticated provisioning routes
 * POST /api/v1/projects and POST /api/v1/projects/[id]/api-keys (#340,
 * follow-up to #339).
 *
 * lib/project-provisioning-route.test.ts proves the routes call the shared
 * helpers with the right arguments — every guard there is a mock. The guards
 * that carry the security weight live one level down (requireApiSession,
 * withApiTenant, requireApiProject, the RBAC predicates, the key generator,
 * the origin gate), and a mock can never notice one being dropped. These
 * tests run the real route handlers against real Postgres and a real Better
 * Auth session, with named tests per tracked mutant:
 *
 *   S1-SESSION-CHECK-DROP   — anonymous/forged sessions must 401
 *   S2-INGEST-BEARER-ACCEPTED — an ingest API key as Bearer must NOT provision
 *   S6-CROSS-WORKSPACE-DOUBLE-DROP — foreign workspace header 403; foreign
 *      project id 404 (requireApiProject scoping)
 *   S7-CAN-ADMIN-ALWAYS     — plain members 403, admins 201
 *   R6-ORIGIN-NULL-ALLOWED  — cookie clients need a same-site Origin (missing
 *      is 403); bearer clients may omit it; `Origin: null`/foreign is 403 for
 *      both (session-route parity)
 *   R8-CONTENT-TYPE-CASE    — case-insensitive application/json still accepted
 *   R10-BODY-ARRAY-ALLOWED  — non-object JSON 400
 *   R14-UNKNOWN-ERROR-SWALLOWED — provisioningError rethrows unknown errors
 *   H3-PREFIX-LEAKS-KEY / H8-PREFIX-LONG — prefix is exactly raw.slice(0,12)
 *   H4-WEAK-RNG / H5-TIMESTAMP-KEY / H6-SHORT-KEY — generated keys are unique,
 *      unpredictable, and hitly_ + 32 base64url characters; a 40-key sample
 *      must cover the full charset and share no long aligned run
 *   H7-HASH-MD5             — stored hash is a 64-hex SHA-256 digest
 *
 * The Cloud-edition cap tests mirror lib/tier-limits.live.test.ts: the cloud
 * seam is loaded first so tier checks consult the seeded tier_limits table
 * (OSS/self-hosted plans stay unlimited by design — #233).
 *
 * next/headers is the ONLY mocked module: it exposes the ambient request's
 * headers/cookies so requireApiSession/withApiTenant resolve exactly as they
 * would inside a live Next request. Auth, the database, RBAC, tier gates, and
 * key generation are all real.
 */
import { useCloudEdition } from './tier-cloud-edition' // must load first: pins the Cloud edition seam
import { signUpEmail } from './test-signup-email'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, before, describe, it, mock } from 'node:test'
import { NextRequest } from 'next/server'
import { and, eq, inArray, sql } from 'drizzle-orm'
import {
  accounts,
  memberships,
  projectApiKeys,
  projectMemberships,
  projects,
  sessions,
  users,
  workspaces,
} from '@hitly/db/schema'
import { TIER_LIMIT_SEED } from '@hitly/core'

// The ambient-request seam: route handlers call headers()/cookies() from
// next/headers, which outside a real Next request needs these backed by the
// headers of the NextRequest we hand to the handler.
let currentHeaders = new Headers()
mock.module('next/headers', {
  namedExports: {
    headers: async () => currentHeaders,
    cookies: async () => {
      const jar = new Map<string, string>()
      const raw = currentHeaders.get('cookie')
      for (const part of raw?.split(';') ?? []) {
        const eqi = part.indexOf('=')
        if (eqi > 0) jar.set(part.slice(0, eqi).trim(), part.slice(eqi + 1).trim())
      }
      return {
        get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) as string } : undefined),
      }
    },
  },
})

process.env.HITLY_TIER_LIMITS_TTL_MS = '0'
process.env.HITLY_TIER_ENTITLEMENTS_TTL_MS = '0'
process.env.HITLY_MAIL_TRANSPORT ??= 'memory'
process.env.HITLY_SIGNUP_ENABLED ??= '1'
process.env.BETTER_AUTH_SECRET ??= 'ci-test-only-4f9b2c7e1a8d6053b2e9c4a7'
process.env.BETTER_AUTH_URL ??= 'http://localhost:3001'
process.env.HITLY_MFA_ENCRYPTION_KEY ??= 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE='
process.env.HITLY_ENCRYPTION_KEK ??= 'MUuABxT4HueJ6x7wI6sNX26957d3cI13fntizJDyynY='
const APP_URL = process.env.BETTER_AUTH_URL

type Database = NonNullable<(typeof import('./db'))['db']>
let database: Database
let authApi: NonNullable<(typeof import('./auth'))['auth']>['api']
let projectsRoute: typeof import('../app/api/v1/projects/route')
let keysRoute: typeof import('../app/api/v1/projects/[id]/api-keys/route')
let provisioning: typeof import('./project-provisioning-route')
let generateApiKey: typeof import('./keys')['generateApiKey']
let hashApiKey: typeof import('./keys')['hashApiKey']
let VerifiedEmailRequiredError: typeof import('./verified-gate')['VerifiedEmailRequiredError']
let TierLimitError: typeof import('./tier-enforcement')['TierLimitError']

const PASSWORD = 'Provisioning-live-1!'
const run = newId400()
const userIds: string[] = []
const workspaceIds: string[] = []
const projectIds: string[] = []

let owner: { id: string; cookie: string }
let member: { id: string; cookie: string }
let adminA: { id: string; cookie: string }
let workspaceA: string
let workspaceB: string
let projectA: string
let ingestRaw: string

// Local copy of newId (./ids loads fine, but keeping this file's fixtures
// independent of any env-sensitive import order).
function newId400(): string {
  return `t_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex')

async function signUpReal(label: string): Promise<{ id: string; cookie: string }> {
  const email = `${label}-${run}@prov-live.example.com`
  await signUpEmail(authApi, { body: { email, password: PASSWORD, name: `User ${label}`, ageConfirmed: true } })
  const { headers } = await authApi.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true })
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  const rows = await database.select().from(users).where(eq(users.email, email)).limit(1)
  const user = rows[0]
  if (!user) throw new Error(`sign-up did not store ${email}`)
  userIds.push(user.id)
  return { id: user.id, cookie }
}

async function makeWorkspace(name: string, plan = 'self-hosted'): Promise<string> {
  const id = `ws_${run}_${name.toLowerCase()}`.slice(0, 36)
  workspaceIds.push(id)
  await database.insert(workspaces).values({ id, name, slug: `${id}-slug`, plan })
  return id
}

async function makeMembership(workspaceId: string, userId: string, role: 'owner' | 'admin' | 'member') {
  await database
    .insert(memberships)
    .values({ id: `mem_${workspaceId.slice(-8)}_${role}_${userId.slice(-6)}`.slice(0, 36), workspaceId, userId, role })
}

async function makeProject(workspaceId: string, name: string): Promise<string> {
  const id = `prj_${run}_${name.toLowerCase().replace(/\W+/g, '')}`.slice(0, 36)
  projectIds.push(id)
  await database.insert(projects).values({ id, workspaceId, name, plugin: 'temporal', credentials: {} })
  return id
}

async function insertKeyRow(workspaceId: string, projectId: string, raw: string, name = 'Ingest') {
  await database.insert(projectApiKeys).values({
    id: `key_${run}_${raw.slice(6, 18)}`.slice(0, 36),
    workspaceId,
    projectId,
    name,
    hashedKey: sha256Hex(raw),
    prefix: raw.slice(0, 12),
  })
}

const countProjects = (workspaceId: string) =>
  database.$count(projects, eq(projects.workspaceId, workspaceId))
const countKeys = (workspaceId: string) =>
  database.$count(projectApiKeys, eq(projectApiKeys.workspaceId, workspaceId))

interface CallOptions {
  cookie?: string | null
  /** Send the session as `Authorization: Bearer <token>` instead of a cookie. */
  bearer?: string | null
  origin?: string | null
  contentType?: string | null
  body?: unknown
  headers?: Record<string, string>
  /** Explicit x-hitly-workspace-id selection; defaults to the suite workspace. */
  workspace?: string
}

// The Better Auth session cookie is `better-auth.session_token=<token>`; the
// bearer plugin accepts that same token in the Authorization header.
function bearerTokenFrom(cookie: string): string {
  const match = /(?:^|;\s*)better-auth\.session_token=([^;]+)/.exec(cookie)
  if (!match) throw new Error('fixture cookie carries no session token')
  return match[1]
}

// The header is authoritative for workspace resolution (it wins over the
// cookie/current-workspace fallback), so every fixture call names its tenant
// explicitly instead of relying on pickCurrentWorkspace.
let defaultWorkspace: string | null = null

function buildRequest(path: string, opts: CallOptions): NextRequest {
  const headers = new Headers()
  if (opts.cookie) headers.set('cookie', opts.cookie)
  if (opts.bearer) headers.set('authorization', `Bearer ${opts.bearer}`)
  if (opts.origin !== null) headers.set('origin', opts.origin ?? APP_URL)
  if (opts.contentType !== null) headers.set('content-type', opts.contentType ?? 'application/json')
  const workspace = opts.workspace ?? defaultWorkspace
  if (workspace) headers.set('x-hitly-workspace-id', workspace)
  for (const [name, value] of Object.entries(opts.headers ?? {})) headers.set(name, value)
  const body =
    opts.body === undefined
      ? undefined
      : typeof opts.body === 'string'
        ? opts.body
        : JSON.stringify(opts.body)
  return new NextRequest(new URL(path, APP_URL), { method: 'POST', headers, body })
}

function callProjects(opts: CallOptions) {
  const request = buildRequest('/api/v1/projects', opts)
  currentHeaders = request.headers
  return projectsRoute.POST(request)
}

function callKeys(projectId: string, opts: CallOptions) {
  const request = buildRequest(`/api/v1/projects/${projectId}/api-keys`, opts)
  currentHeaders = request.headers
  return keysRoute.POST(request, { params: Promise.resolve({ id: projectId }) })
}

const PROJECT_BODY = { name: 'Live pin project', plugin: 'temporal' }

before(async () => {
  await useCloudEdition() // reference the seam so the bundler keeps the mock-registration import
  const dbModule = await import('./db')
  if (!dbModule.db) throw new Error('DATABASE_URL required for provisioning live tests')
  database = dbModule.db
  const authModule = await import('./auth')
  if (!authModule.auth) throw new Error('BETTER_AUTH_SECRET required for provisioning live tests')
  authApi = authModule.auth.api
  projectsRoute = await import('../app/api/v1/projects/route')
  keysRoute = await import('../app/api/v1/projects/[id]/api-keys/route')
  provisioning = await import('./project-provisioning-route')
  const keysLib = await import('./keys')
  generateApiKey = keysLib.generateApiKey
  hashApiKey = keysLib.hashApiKey
  VerifiedEmailRequiredError = (await import('./verified-gate')).VerifiedEmailRequiredError
  TierLimitError = (await import('./tier-enforcement')).TierLimitError

  await database.execute(sql`DELETE FROM rate_limit_buckets`)

  owner = await signUpReal('owner')
  member = await signUpReal('member')
  adminA = await signUpReal('admin-a')
  workspaceA = await makeWorkspace('a')
  workspaceB = await makeWorkspace('b')
  await makeMembership(workspaceA, owner.id, 'owner')
  await makeMembership(workspaceA, member.id, 'member')
  // Admin of workspace A only: the S6 foreign-header pin needs a principal
  // that *would* pass canManage/canAdmin, so workspaceMatches is the only
  // thing standing between a foreign selection and a write.
  await makeMembership(workspaceA, adminA.id, 'admin')
  projectA = await makeProject(workspaceA, 'alpha')
  // The member can *see* projectA (project role 'user') but must not be able
  // to mint keys for it: the 403 under test is the canAdmin predicate, not
  // a missing access record (which would answer 404).
  await database
    .insert(projectMemberships)
    .values({ id: `pmm_${run}_${member.id.slice(-13)}`, workspaceId: workspaceA, projectId: projectA, userId: member.id, role: 'user' })
  defaultWorkspace = workspaceA

  // A real ingest key — what a CLI client uses against /api/v1/ingest —
  // minted with the production generator and stored the production way.
  ingestRaw = generateApiKey().raw
  await insertKeyRow(workspaceA, projectA, ingestRaw)
})

after(async () => {
  await database.execute(sql`DELETE FROM rate_limit_buckets`)
  if (workspaceIds.length > 0) {
    await database
      .delete(projectApiKeys)
      .where(inArray(projectApiKeys.workspaceId, workspaceIds))
    await database.delete(projectMemberships).where(inArray(projectMemberships.workspaceId, workspaceIds))
    await database.delete(projects).where(inArray(projects.id, projectIds))
    await database.delete(memberships).where(inArray(memberships.workspaceId, workspaceIds))
    await database.delete(workspaces).where(inArray(workspaces.id, workspaceIds))
  }
  if (userIds.length > 0) {
    // verifications has no userId column — Better Auth keys them by identifier
    // (the email), and every fixture email embeds the run suffix.
    await database.execute(sql`delete from "verifications" where "identifier" like ${'%' + run + '%'}`)
    await database.delete(sessions).where(inArray(sessions.userId, userIds))
    await database.delete(accounts).where(inArray(accounts.userId, userIds))
    await database.delete(users).where(inArray(users.id, userIds))
  }
})

// ---------------------------------------------------------------------------

describe('POST /api/v1/projects + /api/v1/projects/[id]/api-keys — live guards', { concurrency: false }, () => {
  it('S1-SESSION-CHECK-DROP: anonymous and forged sessions are 401 with no rows written', async () => {
    const projectsBefore = await countProjects(workspaceA)
    const keysBefore = await countKeys(workspaceA)
    for (const cookie of [null, 'better-auth.session_token=forged-value.forged-sig']) {
      const created = await callProjects({ cookie, body: PROJECT_BODY })
      assert.equal(created.status, 401, 'anonymous project creation must be 401')
      const keyed = await callKeys(projectA, { cookie, body: { name: 'x' } })
      assert.equal(keyed.status, 401, 'anonymous key creation must be 401')
    }
    assert.equal(await countProjects(workspaceA), projectsBefore)
    assert.equal(await countKeys(workspaceA), keysBefore)
  })

  it('S2-INGEST-BEARER-ACCEPTED: a real ingest key as Bearer cannot provision (401)', async () => {
    const projectsBefore = await countProjects(workspaceA)
    const keysBefore = await countKeys(workspaceA)
    const authorization = { authorization: `Bearer ${ingestRaw}` }
    const created = await callProjects({ cookie: null, headers: authorization, body: PROJECT_BODY })
    assert.equal(created.status, 401, 'ingest key must not create projects')
    const keyed = await callKeys(projectA, { cookie: null, headers: authorization, body: { name: 'x' } })
    assert.equal(keyed.status, 401, 'ingest key must not create API keys')
    assert.equal(await countProjects(workspaceA), projectsBefore)
    assert.equal(await countKeys(workspaceA), keysBefore)
  })

  it('S6-CROSS-WORKSPACE-DOUBLE-DROP: foreign workspace header 403s both routes', async () => {
    // adminA belongs only to workspace A and holds the admin role there, so
    // canManage/canAdmin would both pass — the explicit-selection mismatch
    // (workspaceMatches) is the ONLY guard against writing into A under a
    // selection for B. Dropping it turns these 403s into 201s.
    const projectsBefore = await countProjects(workspaceA)
    const keysBefore = await countKeys(workspaceA)
    const created = await callProjects({ cookie: adminA.cookie, workspace: workspaceB, body: PROJECT_BODY })
    assert.equal(created.status, 403)
    const keyed = await callKeys(projectA, { cookie: adminA.cookie, workspace: workspaceB, body: { name: 'x' } })
    assert.equal(keyed.status, 403)
    assert.equal(await countProjects(workspaceA), projectsBefore)
    assert.equal(await countKeys(workspaceA), keysBefore)
    assert.equal(await countProjects(workspaceB), 0)
    assert.equal(await countKeys(workspaceB), 0)
  })

  it('S6-CROSS-WORKSPACE-DOUBLE-DROP: a foreign project id is 404 on the key route', async () => {
    // owner belongs only to workspace A; selecting A and naming a project
    // that lives in workspace B must not even be acknowledged. Dropping
    // requireApiProject's scoping would let this fall through as a 201 —
    // never the documented 404.
    const foreign = await makeProject(workspaceB, 'foreign')
    const keysBefore = await countKeys(workspaceB)
    const response = await callKeys(foreign, { cookie: owner.cookie, workspace: workspaceA, body: { name: 'x' } })
    assert.equal(response.status, 404)
    assert.equal(await countKeys(workspaceB), keysBefore)
  })

  it('S7-CAN-ADMIN-ALWAYS: plain members are 403 on both routes; admins get 201', async () => {
    const projectsBefore = await countProjects(workspaceA)
    const keysBefore = await countKeys(workspaceA)
    assert.equal((await callProjects({ cookie: member.cookie, body: PROJECT_BODY })).status, 403)
    assert.equal((await callKeys(projectA, { cookie: member.cookie, body: { name: 'x' } })).status, 403)
    assert.equal(await countProjects(workspaceA), projectsBefore)
    assert.equal(await countKeys(workspaceA), keysBefore)

    // The same calls with the workspace owner must succeed, so the 403 above
    // is the RBAC predicate and not an always-deny.
    const created = await callProjects({ cookie: owner.cookie, body: PROJECT_BODY })
    assert.equal(created.status, 201)
    const keyed = await callKeys(projectA, { cookie: owner.cookie, body: { name: 'Pin key' } })
    assert.equal(keyed.status, 201)
  })

  it('R6-ORIGIN-NULL-ALLOWED: cookie clients need a same-site Origin; null/foreign 403 for everyone', async () => {
    const projectsBefore = await countProjects(workspaceA)
    const keysBefore = await countKeys(workspaceA)
    // Cookie client: a missing Origin is refused like a foreign one, and so
    // are `Origin: null` (opaque origin, e.g. sandboxed frames) and foreign
    // origins — before any write.
    for (const origin of [null, 'null', 'https://evil.example.com']) {
      assert.equal((await callProjects({ cookie: owner.cookie, origin, body: PROJECT_BODY })).status, 403)
      assert.equal((await callKeys(projectA, { cookie: owner.cookie, origin, body: { name: 'x' } })).status, 403)
    }
    // Bearer client: null and foreign Origin stay 403 — no Origin means
    // "non-browser client", it never whitelists a hostile one.
    const token = bearerTokenFrom(owner.cookie)
    for (const origin of ['null', 'https://evil.example.com']) {
      assert.equal((await callProjects({ bearer: token, origin, body: PROJECT_BODY })).status, 403)
      assert.equal((await callKeys(projectA, { bearer: token, origin, body: { name: 'x' } })).status, 403)
    }
    assert.equal(await countProjects(workspaceA), projectsBefore)
    assert.equal(await countKeys(workspaceA), keysBefore)
  })

  it('R6: a bearer client may omit Origin entirely and still provisions (2xx)', async () => {
    // Scripts and CLIs send `Authorization: Bearer <session token>` with no
    // Origin; that combination cannot be cross-site form-submitted, so it
    // must be served, not refused.
    const token = bearerTokenFrom(owner.cookie)
    const created = await callProjects({ bearer: token, origin: null, body: PROJECT_BODY })
    assert.equal(created.status, 201)
    const keyed = await callKeys(projectA, { bearer: token, origin: null, body: { name: 'Bearer key' } })
    assert.equal(keyed.status, 201)
  })

  it('H3/H7/H8: keys return plaintext once, store only a 12-char prefix and a SHA-256 digest', async () => {
    const response = await callKeys(projectA, { cookie: owner.cookie, body: { name: 'Shape key' } })
    assert.equal(response.status, 201)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const { apiKey } = await response.json()
    assert.match(apiKey, /^hitly_[A-Za-z0-9_-]{32}$/, 'issued key must match the documented shape')

    const [row] = await database
      .select()
      .from(projectApiKeys)
      .where(and(eq(projectApiKeys.projectId, projectA), eq(projectApiKeys.name, 'Shape key')))
      .limit(1)
    assert.ok(row, 'the key row must exist')
    assert.equal(row.hashedKey, sha256Hex(apiKey), 'storage must be SHA-256 of the plaintext (H7)')
    assert.match(row.hashedKey, /^[0-9a-f]{64}$/, 'digest must be 64 lowercase hex (an MD5 pin is 32)')
    assert.equal(row.prefix, apiKey.slice(0, 12), 'prefix must equal the leading 12 chars (H3-PREFIX-LEAKS-KEY)')
    assert.equal(row.prefix.length, 12, 'prefix must be exactly 12 chars (H8-PREFIX-LONG)')
    assert.ok(!JSON.stringify(row).includes(apiKey), 'the plaintext must never be persisted')
  })

  it('H4/H5/H6: generated keys are unique, unpredictable, and well-formed', async () => {
    const issued: string[] = []
    for (const label of ['k1', 'k2', 'k3', 'k4']) {
      const response = await callKeys(projectA, { cookie: owner.cookie, body: { name: label } })
      assert.equal(response.status, 201)
      const { apiKey } = await response.json()
      assert.match(apiKey, /^hitly_[A-Za-z0-9_-]{32}$/, 'short or timestamped keys fail the shape (H5/H6)')
      issued.push(apiKey)
    }
    // Timestamp-seeded or weak-RNG generators collide inside a tight loop.
    assert.equal(new Set(issued).size, issued.length, 'keys minted back-to-back must be distinct (H4/H5)')
    const stored = await database
      .select({ hashedKey: projectApiKeys.hashedKey })
      .from(projectApiKeys)
      .where(eq(projectApiKeys.projectId, projectA))
    for (const key of issued) {
      assert.ok(
        stored.some((row) => row.hashedKey === hashApiKey(key)),
        'every issued key must be verifiable by its SHA-256 hash',
      )
    }
  })

  it('H4/H5/H6: a 40-key sample has full charset coverage and no long shared runs', async () => {
    // Shape + uniqueness alone cannot tell a 192-bit CSPRNG from a seeded
    // low-entropy or counter-based generator; a wide sample can.
    const issued: string[] = []
    for (let i = 0; i < 40; i++) {
      const response = await callKeys(projectA, { cookie: owner.cookie, body: { name: `entropy-${i}` } })
      assert.equal(response.status, 201)
      const { apiKey } = await response.json()
      // (a) every key has the documented shape.
      assert.match(apiKey, /^hitly_[A-Za-z0-9_-]{32}$/, `key ${i} must match the documented shape`)
      issued.push(apiKey)
    }
    const bodies = issued.map((key) => key.slice('hitly_'.length))
    // (b) 1280 body characters must cover the full 64-symbol base64url
    // alphabet — a timestamp- or counter-seeded body cannot (missing symbols).
    const seen = new Set(bodies.join(''))
    const expected = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_')
    assert.deepEqual([...seen].sort(), [...expected].sort(), 'the 40-key sample must cover the full charset')
    assert.equal(new Set(issued).size, issued.length, 'a counter generator may not replay a key')
    // (c) characters after `hitly_` must not line up between keys: a counter
    // generator keeps most positions fixed and varies only where the counter
    // moves, so some pair shares a long run at the same positions.
    for (let i = 0; i < issued.length; i++) {
      for (let j = i + 1; j < issued.length; j++) {
        let run = 0
        let maxRun = 0
        for (let p = 0; p < 32; p++) {
          run = bodies[i][p] === bodies[j][p] ? run + 1 : 0
          if (run > maxRun) maxRun = run
        }
        assert.ok(
          maxRun <= 4,
          `keys ${i}/${j} share a ${maxRun}-character run at the same positions — the generator is not random`,
        )
      }
    }
  })

  it('R8-CONTENT-TYPE-CASE: uppercase and parameterised content-types are accepted', async () => {
    const response = await callKeys(projectA, {
      cookie: owner.cookie,
      contentType: 'APPLICATION/JSON; charset=utf-8',
      body: { name: 'Case key' },
    })
    assert.equal(response.status, 201)
  })

  it('R10-BODY-ARRAY-ALLOWED: non-object JSON bodies are 400 without writes', async () => {
    const projectsBefore = await countProjects(workspaceA)
    const keysBefore = await countKeys(workspaceA)
    assert.equal((await callProjects({ cookie: owner.cookie, body: '[]' })).status, 400)
    assert.equal((await callProjects({ cookie: owner.cookie, body: '"a string"' })).status, 400)
    assert.equal((await callProjects({ cookie: owner.cookie, body: '{oops' })).status, 400)
    assert.equal((await callKeys(projectA, { cookie: owner.cookie, body: '[]' })).status, 400)
    assert.equal(await countProjects(workspaceA), projectsBefore)
    assert.equal(await countKeys(workspaceA), keysBefore)
  })

  it('non-JSON content-types are 415 before any write', async () => {
    const projectsBefore = await countProjects(workspaceA)
    const keysBefore = await countKeys(workspaceA)
    assert.equal((await callProjects({ cookie: owner.cookie, contentType: 'text/plain', body: 'name=x' })).status, 415)
    assert.equal((await callKeys(projectA, { cookie: owner.cookie, contentType: null })).status, 415)
    assert.equal(await countProjects(workspaceA), projectsBefore)
    assert.equal(await countKeys(workspaceA), keysBefore)
  })

  it('the api-keys route accepts an omitted or empty body (docs: no fields required)', async () => {
    const omitted = await callKeys(projectA, { cookie: owner.cookie })
    assert.equal(omitted.status, 201)
    const emptyObject = await callKeys(projectA, { cookie: owner.cookie, body: {} })
    assert.equal(emptyObject.status, 201)
    const rows = await database
      .select({ name: projectApiKeys.name })
      .from(projectApiKeys)
      .where(eq(projectApiKeys.projectId, projectA))
    assert.ok(rows.some((row) => row.name === 'Ingest key'), 'an omitted body takes the default key name')
  })

  it('oversize, NUL-bearing, and whitespace-only names are 400, not 500', async () => {
    const projectsBefore = await countProjects(workspaceA)
    const keysBefore = await countKeys(workspaceA)
    const invalidProjects = [
      { name: 'x'.repeat(256), plugin: 'temporal' },
      { name: `   ${'x'.repeat(256)}   `, plugin: 'temporal' }, // trim-then-measure
      { name: 'bad\u0000name', plugin: 'temporal' },
      { name: 'ok name', plugin: 'temporal', description: 'bad\u0000description' },
      { name: '   ', plugin: 'temporal' }, // P4-NAME-WHITESPACE-ALLOWED
    ]
    for (const body of invalidProjects) {
      assert.equal((await callProjects({ cookie: owner.cookie, body })).status, 400)
    }
    for (const body of [{ name: 'k'.repeat(256) }, { name: 'bad\u0000key' }]) {
      assert.equal((await callKeys(projectA, { cookie: owner.cookie, body })).status, 400)
    }
    assert.equal(await countProjects(workspaceA), projectsBefore)
    assert.equal(await countKeys(workspaceA), keysBefore)

    // Exactly 255 after trimming is still accepted — the pin is 255, not less.
    const boundary = await callProjects({
      cookie: owner.cookie,
      body: { name: `  ${'y'.repeat(255)}  `, plugin: 'temporal' },
    })
    assert.equal(boundary.status, 201)
  })

  it('R14-UNKNOWN-ERROR-SWALLOWED: unknown errors propagate; known gates become their status', async () => {
    assert.throws(() => provisioning.provisioningError(new Error('boom')), /boom/)
    const email = provisioning.provisioningError(new VerifiedEmailRequiredError())
    assert.equal(email.status, 403)
    assert.equal((await email.json()).error, 'email_not_verified')
    const tier = provisioning.provisioningError(
      new TierLimitError({ code: 'tier_limit_reached', limitKey: 'api_keys', message: 'At limit', limit: 2, usage: 2 }),
    )
    assert.equal(tier.status, 402)
    assert.equal((await tier.json()).code, 'tier_limit_reached')
  })

  it('HITLY_REQUIRE_VERIFIED_EMAIL: unverified creators get 403 email_not_verified', async () => {
    const unverified = await signUpReal('unverified')
    await database.update(users).set({ emailVerified: false }).where(eq(users.id, unverified.id))
    // Admin so RBAC passes and the verified-email gate is what answers 403.
    await makeMembership(workspaceA, unverified.id, 'admin')
    const projectsBefore = await countProjects(workspaceA)
    const keysBefore = await countKeys(workspaceA)
    process.env.HITLY_REQUIRE_VERIFIED_EMAIL = '1'
    try {
      const created = await callProjects({ cookie: unverified.cookie, body: PROJECT_BODY })
      assert.equal(created.status, 403)
      assert.equal((await created.json()).error, 'email_not_verified')
      const keyed = await callKeys(projectA, { cookie: unverified.cookie, body: { name: 'x' } })
      assert.equal(keyed.status, 403)
      assert.equal((await keyed.json()).error, 'email_not_verified')
    } finally {
      delete process.env.HITLY_REQUIRE_VERIFIED_EMAIL
    }
    assert.equal(await countProjects(workspaceA), projectsBefore)
    assert.equal(await countKeys(workspaceA), keysBefore)
  })
})

// ---------------------------------------------------------------------------

describe('Cloud edition: provisioning respects tier caps at the route boundary', { concurrency: false }, () => {
  // The Cloud seam (useCloudEdition, imported first) makes tier checks read
  // the seeded tier_limits table. OSS behaves as unlimited by design (#233)
  // and is pinned in lib/tier-unlimited.oss.live.test.ts.
  let soloOwner: { id: string; cookie: string }
  let soloWorkspace: string
  let soloProject: string

  before(async () => {
    soloOwner = await signUpReal('solo')
    soloWorkspace = await makeWorkspace('solo', 'solo')
    await makeMembership(soloWorkspace, soloOwner.id, 'owner')
    soloProject = await makeProject(soloWorkspace, 'capped')
    defaultWorkspace = soloWorkspace
  })

  after(async () => {
    defaultWorkspace = null
  })

  it('POST /api/v1/projects returns 402 once the plan live-project cap is reached', async () => {
    const cap = TIER_LIMIT_SEED.live_projects.solo
    assert.ok(cap !== null, 'solo must have a seeded live_projects cap')
    // soloProject already occupies one slot; top the workspace up to the cap.
    for (let i = 0; i < cap - 1; i++) await makeProject(soloWorkspace, `at-cap-${i}`)
    assert.equal(await countProjects(soloWorkspace), cap)
    const response = await callProjects({ cookie: soloOwner.cookie, body: PROJECT_BODY })
    assert.equal(response.status, 402, 'over-cap project creation must be 402')
    const body = await response.json()
    assert.equal(body.code, 'tier_limit_reached')
    assert.equal(body.limitKey, 'live_projects')
    assert.equal(await countProjects(soloWorkspace), cap, 'the refused project must not exist')
  })

  it('POST /api/v1/projects/[id]/api-keys returns 402 once the plan api-key cap is reached', async () => {
    const cap = TIER_LIMIT_SEED.api_keys.solo
    assert.ok(cap !== null, 'solo must have a seeded api_keys cap')
    for (let i = 0; i < cap; i++) await insertKeyRow(soloWorkspace, soloProject, generateApiKey().raw, `cap-${i}`)
    assert.equal(await countKeys(soloWorkspace), cap)
    const response = await callKeys(soloProject, { cookie: soloOwner.cookie, body: { name: 'over cap' } })
    assert.equal(response.status, 402, 'over-cap key creation must be 402')
    const body = await response.json()
    assert.equal(body.code, 'tier_limit_reached')
    assert.equal(body.limitKey, 'api_keys')
    assert.equal(await countKeys(soloWorkspace), cap, 'the refused key must not exist')
  })
})
