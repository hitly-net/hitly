import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextResponse } from 'next/server'
import {
  handleCallbacksDelete,
  handleCallbacksGet,
  handleCallbacksPatch,
  handleCallbacksPost,
  type CallbacksProjectCheck,
  type CallbacksRouteDeps,
} from './registered-callbacks-route'
import type { RegisteredCallbackPublic } from './registered-callbacks'

/**
 * REST surface for Project settings → Callbacks (issue #222), unit-tested
 * against an in-memory registry so the contract is pinned without a session
 * or a database (pattern: lib/original-request-route.test.ts):
 *
 *  - admin-only: a member, or a project the caller cannot see, never reaches
 *    the registry — and no handler has an API-key branch at all;
 *  - write-only secret: no response body ever contains the stored secret,
 *    only the fingerprint;
 *  - validation and not-found failures surface as 400/404 with the message.
 */

const SECRET = 'whsec_AbCdEf0123456789AbCdEf0123456789AbCdEf01'
const URL_OK = 'https://hooks.example.com/hitly'

interface Row {
  id: string
  url: string
  authMode: string
  secret: string
  createdAt: number
  updatedAt: number
  receiveDecisionsWithoutCallbackUrl?: boolean
}

function fingerprint(secret: string): string {
  // Stand-in for the lib's sha256 prefix: the route must never echo it back
  // as a secret, and tests only need it to be stable and short.
  return secret.slice(0, 8)
}

function toPublic(row: Row): RegisteredCallbackPublic {
  return {
    id: row.id,
    url: row.url,
    authMode: row.authMode as RegisteredCallbackPublic['authMode'],
    fingerprint: fingerprint(row.secret),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    receiveDecisionsWithoutCallbackUrl: row.receiveDecisionsWithoutCallbackUrl === true,
  }
}

interface Harness {
  deps: CallbacksRouteDeps
  rows: Row[]
  calls: string[]
}

function harness(options: { canAdmin?: boolean; found?: boolean } = {}): Harness {
  const canAdmin = options.canAdmin ?? true
  const found = options.found ?? true
  const rows: Row[] = []
  const calls: string[] = []
  let seq = 0

  const requireProject = async (): Promise<CallbacksProjectCheck> => {
    calls.push('requireProject')
    if (!found) {
      return { ok: false, response: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
    }
    return { ok: true, canAdmin }
  }

  return {
    rows,
    calls,
    deps: {
      requireProject,
      listCallbacks: async () => {
        calls.push('list')
        return rows.map(toPublic)
      },
      addCallback: async (_projectId, input) => {
        calls.push('add')
        if (!input.url.startsWith('https://')) return { error: 'Callback URL must use https' }
        if (input.secret.trim().length < 16) return { error: 'Secret must be at least 16 characters' }
        if (!['bearer', 'standard-webhooks', 'hub-signature-256'].includes(input.authMode)) {
          return { error: 'Unsupported auth mode' }
        }
        if (rows.some((row) => row.url === input.url.trim())) {
          return { error: 'A callback for this URL already exists' }
        }
        const now = Math.floor(Date.now() / 1000)
        const row: Row = {
          id: `cb_${++seq}`,
          url: input.url.trim(),
          authMode: input.authMode,
          secret: input.secret,
          createdAt: now,
          updatedAt: now,
          ...(input.receiveDecisionsWithoutCallbackUrl === true ? { receiveDecisionsWithoutCallbackUrl: true } : {}),
        }
        rows.push(row)
        return { ok: true, callback: toPublic(row) }
      },
      updateCallback: async (_projectId, id, patch) => {
        calls.push('update')
        const row = rows.find((entry) => entry.id === id)
        if (!row) return { error: 'Callback not found' }
        if (patch.secret !== undefined && patch.secret.trim().length < 16) {
          return { error: 'Secret must be at least 16 characters' }
        }
        // Mirrors the lib's S6 rule: re-pointing or re-modening needs its own
        // secret, so the route is exercised against the same precondition.
        const newSecret = patch.secret === undefined ? '' : patch.secret.trim()
        const changedEndpoint =
          (patch.url !== undefined && patch.url.trim() !== row.url) ||
          (patch.authMode !== undefined && patch.authMode !== row.authMode)
        if (changedEndpoint && !newSecret) {
          return { error: 'Changing the callback URL or auth mode requires a new secret' }
        }
        if (patch.url !== undefined) row.url = patch.url.trim()
        if (patch.authMode !== undefined) row.authMode = patch.authMode
        if (patch.secret !== undefined) row.secret = patch.secret
        // the opt-in is an operator preference, so — unlike url or
        // authMode — toggling it never requires a new secret.
        if (patch.receiveDecisionsWithoutCallbackUrl === true) {
          row.receiveDecisionsWithoutCallbackUrl = true
        } else if (patch.receiveDecisionsWithoutCallbackUrl === false) {
          delete row.receiveDecisionsWithoutCallbackUrl
        }
        row.updatedAt += 1
        return { ok: true, callback: toPublic(row) }
      },
      removeCallback: async (_projectId, id) => {
        calls.push('remove')
        const index = rows.findIndex((entry) => entry.id === id)
        if (index < 0) return { error: 'Callback not found' }
        rows.splice(index, 1)
        return { ok: true }
      },
    },
  }
}

async function jsonOf(response: NextResponse): Promise<Record<string, unknown>> {
  return (await response.clone().json()) as Record<string, unknown>
}

describe('registered callbacks REST route (issue #222)', () => {
  it('GET lists public rows with no secret anywhere in the body', async () => {
    const h = harness()
    await h.deps.addCallback('prj_1', { url: URL_OK, authMode: 'bearer', secret: SECRET })
    const response = await handleCallbacksGet('prj_1', h.deps)
    assert.equal(response.status, 200)
    const text = JSON.stringify(await jsonOf(response))
    assert.ok(text.includes(URL_OK), 'the url is listed')
    assert.ok(!text.includes(SECRET), 'the secret is never serialised')
    const body = (await jsonOf(response)) as { callbacks: Array<Record<string, unknown>> }
    assert.equal(Object.prototype.hasOwnProperty.call(body.callbacks[0], 'secret'), false)
    assert.match(String(body.callbacks[0].fingerprint), /^.{8}$/)
  })

  it('GET is admin-only and invisible projects keep their 404', async () => {
    const member = await handleCallbacksGet('prj_1', harness({ canAdmin: false }).deps)
    assert.equal(member.status, 403)
    assert.equal((await jsonOf(member)).error, 'Forbidden')

    const missing = await handleCallbacksGet('prj_x', harness({ found: false }).deps)
    assert.equal(missing.status, 404)
  })

  it('POST creates a callback, returns 201 with the public row only', async () => {
    const h = harness()
    const response = await handleCallbacksPost(
      { url: URL_OK, authMode: 'standard-webhooks', secret: SECRET },
      'prj_1',
      h.deps,
    )
    assert.equal(response.status, 201)
    const body = (await jsonOf(response)) as { callback: Record<string, unknown> }
    assert.equal(body.callback.url, URL_OK)
    assert.equal(body.callback.authMode, 'standard-webhooks')
    assert.equal(Object.prototype.hasOwnProperty.call(body.callback, 'secret'), false)
    assert.ok(!JSON.stringify(body).includes(SECRET))
    assert.equal(h.rows[0].secret, SECRET, 'the registry holds the secret, not the route')
  })

  it('POST surfaces validation refusals as 400 with the message', async () => {
    const h = harness()
    const insecure = await handleCallbacksPost({ url: 'http://hooks.example.com', authMode: 'bearer', secret: SECRET }, 'prj_1', h.deps)
    assert.equal(insecure.status, 400)
    assert.match(String((await jsonOf(insecure)).error), /https/)

    const short = await handleCallbacksPost({ url: URL_OK, authMode: 'bearer', secret: 'short' }, 'prj_1', h.deps)
    assert.equal(short.status, 400)
    assert.match(String((await jsonOf(short)).error), /16 characters/)

    const mode = await handleCallbacksPost({ url: URL_OK, authMode: 'basic', secret: SECRET }, 'prj_1', h.deps)
    assert.equal(mode.status, 400)
    assert.match(String((await jsonOf(mode)).error), /auth mode/)

    await handleCallbacksPost({ url: URL_OK, authMode: 'bearer', secret: SECRET }, 'prj_1', h.deps)
    const dupe = await handleCallbacksPost({ url: URL_OK, authMode: 'bearer', secret: SECRET }, 'prj_1', h.deps)
    assert.equal(dupe.status, 400)
    assert.match(String((await jsonOf(dupe)).error), /already exists/)
  })

  it('POST from a member never touches the registry', async () => {
    const h = harness({ canAdmin: false })
    const response = await handleCallbacksPost({ url: URL_OK, authMode: 'bearer', secret: SECRET }, 'prj_1', h.deps)
    assert.equal(response.status, 403)
    assert.equal(h.rows.length, 0)
    assert.deepEqual(h.calls, ['requireProject'])
  })

  it('PATCH rotates the secret in place and reports only the new fingerprint', async () => {
    const h = harness()
    const created = await handleCallbacksPost({ url: URL_OK, authMode: 'bearer', secret: SECRET }, 'prj_1', h.deps)
    const id = String(((await jsonOf(created)) as { callback: { id: string } }).callback.id)

    const rotated = await handleCallbacksPatch({ id, secret: 'a-completely-different-secret' }, 'prj_1', h.deps)
    assert.equal(rotated.status, 200)
    assert.equal(h.rows[0].secret, 'a-completely-different-secret')
    assert.ok(!JSON.stringify(await jsonOf(rotated)).includes('a-completely-different-secret'))

    const noId = await handleCallbacksPatch({ secret: 'another-secret-long-enough' }, 'prj_1', h.deps)
    assert.equal(noId.status, 400)

    const noChange = await handleCallbacksPatch({ id }, 'prj_1', h.deps)
    assert.equal(noChange.status, 400)

    const gone = await handleCallbacksPatch({ id: 'cb_nope', secret: 'another-secret-long-enough' }, 'prj_1', h.deps)
    assert.equal(gone.status, 404)
  })

  it('PATCH re-pointing or re-modening without a new secret is a 400 (S6)', async () => {
    const h = harness()
    const created = await handleCallbacksPost({ url: URL_OK, authMode: 'bearer', secret: SECRET }, 'prj_1', h.deps)
    const id = String(((await jsonOf(created)) as { callback: { id: string } }).callback.id)

    const rePointed = await handleCallbacksPatch({ id, url: 'https://other-receiver.example.com/hook' }, 'prj_1', h.deps)
    assert.equal(rePointed.status, 400)
    assert.match(String((await jsonOf(rePointed)).error), /requires a new secret/)

    const reModeled = await handleCallbacksPatch({ id, authMode: 'hub-signature-256' }, 'prj_1', h.deps)
    assert.equal(reModeled.status, 400)
    assert.match(String((await jsonOf(reModeled)).error), /requires a new secret/)

    assert.equal(h.rows[0].url, URL_OK, 'the row was not moved')
    assert.equal(h.rows[0].authMode, 'bearer', 'the row was not re-modened')
    assert.equal(h.rows[0].secret, SECRET, 'the old credential stayed put')
  })

  it('DELETE removes a callback, 404s for an unknown id, 400s without one', async () => {
    const h = harness()
    const created = await handleCallbacksPost({ url: URL_OK, authMode: 'bearer', secret: SECRET }, 'prj_1', h.deps)
    const id = String(((await jsonOf(created)) as { callback: { id: string } }).callback.id)

    const removed = await handleCallbacksDelete(new URLSearchParams({ id }), 'prj_1', h.deps)
    assert.equal(removed.status, 200)
    assert.deepEqual(await jsonOf(removed), { ok: true })
    assert.equal(h.rows.length, 0)

    const again = await handleCallbacksDelete(new URLSearchParams({ id }), 'prj_1', h.deps)
    assert.equal(again.status, 404)

    const missing = await handleCallbacksDelete(new URLSearchParams(), 'prj_1', h.deps)
    assert.equal(missing.status, 400)
  })

  it('POST → GET → DELETE round-trips through the public projection only', async () => {
    const h = harness()
    await handleCallbacksPost({ url: URL_OK, authMode: 'bearer', secret: SECRET }, 'prj_1', h.deps)
    const listed = await handleCallbacksGet('prj_1', h.deps)
    assert.equal(((await jsonOf(listed)) as { callbacks: unknown[] }).callbacks.length, 1)
    await handleCallbacksDelete(new URLSearchParams({ id: 'cb_1' }), 'prj_1', h.deps)
    const after = await handleCallbacksGet('prj_1', h.deps)
    assert.equal(((await jsonOf(after)) as { callbacks: unknown[] }).callbacks.length, 0)
  })

  // the per-callback opt-in travels through the REST surface as a
  // plain boolean — settable on POST, toggleable on PATCH without a secret,
  // and anything non-boolean is a 400 before the registry is touched.
  it('POST accepts the opt-in; GET reports it; absent means false', async () => {
    const h = harness()
    const opted = await handleCallbacksPost(
      { url: URL_OK, authMode: 'bearer', secret: SECRET, receiveDecisionsWithoutCallbackUrl: true },
      'prj_1',
      h.deps,
    )
    assert.equal(opted.status, 201)
    const body = (await jsonOf(opted)) as { callback: Record<string, unknown> }
    assert.equal(body.callback.receiveDecisionsWithoutCallbackUrl, true)

    const plain = await handleCallbacksPost(
      { url: 'https://plain.example.com/hook', authMode: 'bearer', secret: SECRET },
      'prj_1',
      h.deps,
    )
    const plainBody = (await jsonOf(plain)) as { callback: Record<string, unknown> }
    assert.equal(plainBody.callback.receiveDecisionsWithoutCallbackUrl, false, 'absent means off')

    const listed = (await jsonOf(await handleCallbacksGet('prj_1', h.deps))) as {
      callbacks: Array<Record<string, unknown>>
    }
    assert.deepEqual(
      listed.callbacks.map((row) => [row.url, row.receiveDecisionsWithoutCallbackUrl]),
      [
        [URL_OK, true],
        ['https://plain.example.com/hook', false],
      ],
    )
  })

  it('POST rejects a non-boolean opt-in with 400 before touching the registry', async () => {
    const h = harness()
    for (const bad of ['yes', 'true', 'false', 1, null, {}, []]) {
      const response = await handleCallbacksPost(
        { url: URL_OK, authMode: 'bearer', secret: SECRET, receiveDecisionsWithoutCallbackUrl: bad },
        'prj_1',
        h.deps,
      )
      assert.equal(response.status, 400, `${JSON.stringify(bad)} is rejected`)
      assert.match(String((await jsonOf(response)).error), /receiveDecisionsWithoutCallbackUrl must be a boolean/)
    }
    assert.equal(h.rows.length, 0)
    assert.ok(!h.calls.includes('add'), 'no registry write happened')
  })

  it('PATCH toggles the opt-in with no secret, on and back off', async () => {
    const h = harness()
    const created = await handleCallbacksPost({ url: URL_OK, authMode: 'bearer', secret: SECRET }, 'prj_1', h.deps)
    const id = String(((await jsonOf(created)) as { callback: { id: string } }).callback.id)

    const on = await handleCallbacksPatch({ id, receiveDecisionsWithoutCallbackUrl: true }, 'prj_1', h.deps)
    assert.equal(on.status, 200)
    assert.equal(((await jsonOf(on)) as { callback: Record<string, unknown> }).callback.receiveDecisionsWithoutCallbackUrl, true)
    assert.equal(h.rows[0].receiveDecisionsWithoutCallbackUrl, true)

    const off = await handleCallbacksPatch({ id, receiveDecisionsWithoutCallbackUrl: false }, 'prj_1', h.deps)
    assert.equal(off.status, 200)
    assert.equal(h.rows[0].receiveDecisionsWithoutCallbackUrl, undefined, 'off stores as absent')
    assert.equal(h.rows[0].secret, SECRET, 'toggling is not a credential change — no rotation happened')

    const bad = await handleCallbacksPatch({ id, receiveDecisionsWithoutCallbackUrl: 'maybe' }, 'prj_1', h.deps)
    assert.equal(bad.status, 400)
    assert.equal(h.rows[0].receiveDecisionsWithoutCallbackUrl, undefined, 'the bad value changed nothing')

    for (const text of ['true', 'false']) {
      const coerced = await handleCallbacksPatch({ id, receiveDecisionsWithoutCallbackUrl: text }, 'prj_1', h.deps)
      assert.equal(coerced.status, 400, `${text} is a string, not a boolean — no coercion`)
      assert.equal(h.rows[0].receiveDecisionsWithoutCallbackUrl, undefined, 'the string changed nothing')
    }
  })
})
