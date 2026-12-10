/**
 * LIVE Postgres, own throwaway database: pins the seat gate on the invite
 * ACCEPT path (hitly-net/hitly-cloud#45 requires proof that new-use gates
 * fire on accept/process paths, including the REST route).
 *
 * The accept path deliberately has NO seat gate, and that is only safe
 * because of two properties these tests pin:
 *  1. accepting an invite is never NEW use — the pending invite already
 *     occupies its seat unit, so the accept converts a counted unit instead of
 *     adding one, and it stays allowed even when the workspace is already over
 *     the cap (the post-downgrade state an admin is warned about);
 *  2. nothing over the cap can reach the accept path, because the only ways to
 *     create a seat unit (new invite, member add) ARE gated before any write.
 * Plus single use: a consumed token cannot mint a second membership.
 *
 * Runs under the CLOUD edition (./tier-cloud-edition pins it): since #233 the
 * OSS edition passes every gate without reading the tier tables at all, so
 * the seat refusals asserted here exist only as Cloud — which is exactly the
 * deployment the downgrade warning this test supports ships in. Side-effect
 * import form: the seam must be evaluated before any module whose graph
 * reaches `@hitly/cloud`, and it has no bindings this file uses.
 */
import './tier-cloud-edition'
process.env.HITLY_MAIL_TRANSPORT = 'memory'

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { after, before, describe, it } from 'node:test'
import path from 'node:path'
import pg from 'pg'

const BASE_URL = process.env.DATABASE_URL ?? ['postgres://', 'hitly:hitly@localhost:5432/', 'hitly'].join('')
const REPO_ROOT = path.join(__dirname, '../..')
const DB = 'hitly_invite_accept_tier'
const APP_URL = process.env.BETTER_AUTH_URL ?? 'http://localhost:3001'
/** Solo's seat cap in the migration seed (tier_limits). */
const SOLO_SEATS = 2

function urlWithDatabase(url: string, database: string): string {
  const parsed = new URL(url)
  parsed.pathname = `/${database}`
  return parsed.toString()
}
const TARGET_URL = urlWithDatabase(BASE_URL, DB)

let client: pg.Client
let invitesLib: typeof import('./invites')
let tier: typeof import('./tier-enforcement')
let handleInviteAccept: typeof import('./invite-routes').handleInviteAccept
let database: NonNullable<typeof import('./db').db>

async function addUser(id: string, email: string, verified = true): Promise<void> {
  await client.query(
    `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
     VALUES ($1, $1, $2, $3, now(), now())`,
    [id, email, verified],
  )
}

async function addMember(userId: string, role = 'member'): Promise<void> {
  await client.query(
    `INSERT INTO memberships (id, workspace_id, user_id, role, created_at)
     VALUES ('mb_' || $1, 'ws_ia', $1, $2, now())`,
    [userId, role],
  )
}

/** Inserts a pending invite with a real token; returns the accept token. */
async function pendingInvite(email: string, id: string): Promise<string> {
  const token = invitesLib.generateInviteToken()
  await client.query(
    `INSERT INTO invites (id, workspace_id, email, role, token_hash, accepted_at, expires_at, created_at)
     VALUES ($1, 'ws_ia', $2, 'member', $3, NULL, now() + interval '7 days', now())`,
    [id, email, invitesLib.hashInviteToken(token)],
  )
  return token
}

async function seatUnits(): Promise<number> {
  return tier.seatUnits(database, 'ws_ia')
}

function acceptRequest(token: string): Request {
  return new Request(new URL('/api/v1/invites/accept', APP_URL), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: new URL(APP_URL).origin },
    body: JSON.stringify({ token }),
  })
}

/** The REST accept route with stubbed auth edges: the session is this account. */
function acceptAs(userId: string, email: string, token: string) {
  return handleInviteAccept(acceptRequest(token), {
    getSessionUser: async () => ({ id: userId, email, ageConfirmedAt: new Date() }),
    findUserIdByEmail: async () => userId,
    signUp: async () => {
      throw new Error('not used: these tests accept while signed in')
    },
  })
}

async function resetMembers(members: string[]): Promise<void> {
  await client.query(`DELETE FROM memberships WHERE workspace_id = 'ws_ia'`)
  for (const member of members) await addMember(member)
}

async function resetInvites(): Promise<void> {
  await client.query(`DELETE FROM invites WHERE workspace_id = 'ws_ia'`)
}

before(async () => {
  const admin = new pg.Client({ connectionString: BASE_URL })
  await admin.connect()
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`)
  await admin.query(`CREATE DATABASE ${DB}`)
  await admin.end()

  execFileSync('yarn', ['workspace', '@hitly/db', 'db:migrate'], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: TARGET_URL },
    stdio: 'pipe',
    timeout: 180_000,
  })

  // Set the database before importing anything that opens a pool.
  process.env.DATABASE_URL = TARGET_URL
  invitesLib = await import('./invites')
  tier = await import('./tier-enforcement')
  handleInviteAccept = (await import('./invite-routes')).handleInviteAccept
  const { db } = await import('./db')
  if (!db) throw new Error('DATABASE_URL required for tests')
  database = db

  client = new pg.Client({ connectionString: TARGET_URL })
  await client.connect()

  await client.query(
    `INSERT INTO workspaces (id, name, slug, plan, created_at, updated_at)
     VALUES ('ws_ia', 'Accept Co', 'ws-ia', 'solo', now(), now())`,
  )
  await addUser('usr_owner', 'owner@example.test')
  await addMember('usr_owner', 'owner')
  for (const id of ['usr_a', 'usr_b', 'usr_c']) await addUser(id, `${id}@example.test`)
})

after(async () => {
  await client?.end()
  // Close the app pool before the FORCE drop, or its live connections are cut
  // mid-flight and surface as an uncaughtException after the run.
  const { pool } = await import('./db')
  await pool?.end()
  const admin = new pg.Client({ connectionString: BASE_URL })
  await admin.connect()
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`)
  await admin.end()
})

describe('invite accept vs the seat cap (live)', () => {
  it('at cap, the REST accept route converts the counted invite into a membership', async () => {
    await resetMembers(['usr_owner', 'usr_a']) // 2 units: owner + member
    const token = await pendingInvite('usr_b@example.test', 'inv_at_cap')
    // The pending invite is the second... third unit; the cap counts it.
    assert.ok((await seatUnits()) >= SOLO_SEATS, 'fixture must be at or over cap')

    const response = await acceptAs('usr_b', 'usr_b@example.test', token)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      ok: true,
      workspaceId: 'ws_ia',
      redirectTo: '/inbox',
    })

    const rows = await client.query(
      `SELECT 1 FROM memberships WHERE workspace_id = 'ws_ia' AND user_id = 'usr_b'`,
    )
    assert.equal(rows.rowCount, 1, 'the accepted invite must become a membership')
    const invite = await client.query(`SELECT accepted_at FROM invites WHERE id = 'inv_at_cap'`)
    assert.ok(invite.rows[0].accepted_at, 'the token must be consumed')
  })

  it('over cap (post-downgrade state), accepting an existing invite is still allowed', async () => {
    // Simulate the state the downgrade warning describes: the plan tightened
    // under an already-counted invite. Existing resources stay usable — the
    // invited person keeps the seat their invite already occupied.
    await resetMembers(['usr_owner', 'usr_a', 'usr_b']) // 3 members: over solo cap
    const token = await pendingInvite('usr_c@example.test', 'inv_over_cap')
    assert.equal(await seatUnits(), 4, 'fixture must be over the cap')

    const result = await invitesLib.acceptInviteAsUser(token, {
      id: 'usr_c',
      email: 'usr_c@example.test',
    })
    assert.deepEqual(result, { ok: true, workspaceId: 'ws_ia' })
    assert.equal(await seatUnits(), 4, 'accepting converts a unit, it never adds one')
  })

  it('while over cap, a NEW invite is refused with the stable code and writes nothing', async () => {
    await resetMembers(['usr_owner', 'usr_a', 'usr_b']) // over cap
    await resetInvites()
    const error = await invitesLib
      .createAndSendWorkspaceInvite({
        actorUserId: 'usr_owner',
        workspaceId: 'ws_ia',
        workspaceName: 'Accept Co',
        email: 'smuggle@example.test',
        role: 'member',
        invitedByUserId: 'usr_owner',
        appUrl: APP_URL,
        send: async () => ({ delivered: true }),
      })
      .then(() => null)
      .catch((thrown: unknown) => thrown)

    assert.ok(error instanceof tier.TierLimitError, 'the seat gate must refuse the new invite')
    const refusal = error as InstanceType<typeof tier.TierLimitError>
    assert.equal(refusal.code, 'tier_limit_reached')
    assert.equal(refusal.refusal.limitKey, 'seats')
    const rows = await client.query(`SELECT 1 FROM invites WHERE email = 'smuggle@example.test'`)
    assert.equal(rows.rowCount, 0, 'a refused invite must leave no row behind')
  })

  it('a consumed token cannot add a second person (single use closes the replay)', async () => {
    await resetMembers(['usr_owner'])
    await resetInvites()
    const token = await pendingInvite('usr_a@example.test', 'inv_single')

    const first = await invitesLib.acceptInviteAsUser(token, { id: 'usr_a', email: 'usr_a@example.test' })
    assert.equal(first.ok, true)

    // Same token, different account: the seat the token paid for is taken.
    const replay = await invitesLib.acceptInviteAsUser(token, { id: 'usr_b', email: 'usr_b@example.test' })
    assert.equal(replay.ok, false)
    assert.equal((replay as { reason: string }).reason, 'used')
    const rows = await client.query(
      `SELECT 1 FROM memberships WHERE workspace_id = 'ws_ia' AND user_id = 'usr_b'`,
    )
    assert.equal(rows.rowCount, 0, 'a replayed token must not write a membership')
  })
})
