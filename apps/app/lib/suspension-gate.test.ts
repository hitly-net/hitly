/**
 * Unit tests for the suspension sign-in gate: which routes are checked, and
 * what the response-side rewrite does when the minted session belongs to a
 * suspended user (refusal shape, cookie drop, session revocation, fail
 * closed). Attribution, status lookup and revocation run against injected
 * deps here; the real Better Auth + Postgres paths are covered live in
 * suspension-gate.live.test.ts.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  SUSPENDED_SIGN_IN_MESSAGE,
  gateSuspendedSignIn,
  isSessionMintRoute,
} from './suspension-gate'

const APP = 'http://localhost:3001'
process.env.BETTER_AUTH_URL ??= APP

function requestFor(path: string, method = 'POST'): Request {
  return new Request(`${APP}/api/auth${path}`, { method })
}

function mintResponse(opts: {
  status?: number
  cookie?: string | null
  body?: unknown
} = {}): Response {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (opts.cookie !== null) {
    headers.append('set-cookie', opts.cookie ?? 'better-auth.session_token=abc123; Path=/; HttpOnly')
  }
  const body = opts.body === undefined ? JSON.stringify({ user: { id: 'u-1' } }) : JSON.stringify(opts.body)
  return new Response(opts.status === 302 ? null : body, {
    status: opts.status ?? 200,
    headers,
  })
}

function fakeDatabase(opts: {
  user?: { suspendedAt: Date | null } | null
  deleteThrows?: boolean
  selectThrows?: boolean
}) {
  const deleted: string[] = []
  const database = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (opts.selectThrows) throw new Error('db down')
            return opts.user ? [opts.user] : []
          },
        }),
      }),
    }),
    delete: () => ({
      // Record which column the delete was scoped to (token vs user id) by
      // reading the bound value out of the drizzle condition's chunks.
      where: async (condition: unknown) => {
        if (opts.deleteThrows) throw new Error('revoke failed')
        deleted.push(`sessions:${boundValue(condition) ?? 'unknown'}`)
      },
    }),
  }
  return { database: database as never, deleted }
}

function boundValue(condition: unknown): string | null {
  const chunks = (condition as { queryChunks?: unknown[] } | null)?.queryChunks
  if (!Array.isArray(chunks)) return null
  for (const chunk of chunks) {
    if (chunk && typeof chunk === 'object' && 'value' in chunk && typeof (chunk as { value: unknown }).value === 'string') {
      return (chunk as { value: string }).value
    }
  }
  return null
}

const never = async () => {
  throw new Error('sessionUserOf must not run when the body carries the user')
}

describe('isSessionMintRoute', () => {
  it('covers the MFA hold set plus the UV passkey sign-in', () => {
    assert.equal(isSessionMintRoute(requestFor('/sign-in/email')), true)
    assert.equal(isSessionMintRoute(requestFor('/sign-up/email')), true)
    assert.equal(isSessionMintRoute(requestFor('/passkey/verify-authentication')), true)
    assert.equal(isSessionMintRoute(requestFor('/callback/github', 'GET')), true)
  })

  it('leaves non-sign-in routes alone', () => {
    for (const [path, method] of [
      ['/get-session', 'GET'],
      ['/sign-out', 'POST'],
      ['/update-user', 'POST'],
      ['/passkey/generate-authenticate-options', 'GET'],
      ['/request-password-reset', 'POST'],
      ['/nope', 'GET'],
    ] as const) {
      assert.equal(isSessionMintRoute(requestFor(path, method)), false, `${method} ${path}`)
    }
  })
})

describe('gateSuspendedSignIn pass-through', () => {
  it('forwards non-mint routes untouched', async () => {
    const { database } = fakeDatabase({ user: { suspendedAt: new Date() } })
    const response = mintResponse()
    const out = await gateSuspendedSignIn(requestFor('/get-session', 'GET'), response, { database, sessionUserOf: never })
    assert.equal(out, response)
  })

  it('forwards mint responses without a fresh session cookie (failed sign-in)', async () => {
    const { database, deleted } = fakeDatabase({ user: { suspendedAt: new Date() } })
    const response = new Response(JSON.stringify({ error: { message: 'Invalid email or password' } }), {
      status: 401,
      headers: { 'set-cookie': 'better-auth.session_token=x; Path=/; Max-Age=0' },
    })
    const out = await gateSuspendedSignIn(requestFor('/sign-in/email'), response, { database, sessionUserOf: never })
    assert.equal(out, response)
    assert.deepEqual(deleted, [])
  })

  it('forwards a mint for an active user, body still readable', async () => {
    const { database, deleted } = fakeDatabase({ user: { suspendedAt: null } })
    const response = mintResponse()
    const out = await gateSuspendedSignIn(requestFor('/sign-in/email'), response, { database, sessionUserOf: never })
    assert.equal(out, response)
    assert.deepEqual(await out.json(), { user: { id: 'u-1' } })
    assert.deepEqual(deleted, [])
  })
})

describe('gateSuspendedSignIn refusal', () => {
  it('refuses a suspended email sign-in with the neutral 403 and revokes the session', async () => {
    const { database, deleted } = fakeDatabase({ user: { suspendedAt: new Date() } })
    const logs: string[] = []
    const out = await gateSuspendedSignIn(requestFor('/sign-in/email'), mintResponse(), {
      database,
      log: (line) => logs.push(line),
      sessionUserOf: never,
    })
    assert.equal(out.status, 403)
    assert.equal(out.headers.get('set-cookie'), null, 'the minted session cookie must be dropped')
    assert.equal(out.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await out.json(), {
      message: SUSPENDED_SIGN_IN_MESSAGE,
      error: { message: SUSPENDED_SIGN_IN_MESSAGE },
    })
    assert.deepEqual(deleted, ['sessions:u-1'], 'the minted session row must be deleted')
    assert.ok(logs.some((line) => line.includes('user=u-1')))
  })

  it('refuses a suspended passkey sign-in (uv-satisfies-mfa is still a mint)', async () => {
    const { database, deleted } = fakeDatabase({ user: { suspendedAt: new Date() } })
    const out = await gateSuspendedSignIn(requestFor('/passkey/verify-authentication'), mintResponse(), {
      database,
      sessionUserOf: async () => 'u-1',
    })
    assert.equal(out.status, 403)
    assert.deepEqual(deleted, ['sessions:u-1'])
  })

  it('redirects a social callback mint to /login?suspended=1', async () => {
    const { database, deleted } = fakeDatabase({ user: { suspendedAt: new Date() } })
    const out = await gateSuspendedSignIn(requestFor('/callback/github', 'GET'), mintResponse({ status: 302 }), {
      database,
      sessionUserOf: async () => 'u-1',
    })
    assert.equal(out.status, 302)
    assert.equal(out.headers.get('location'), `${APP}/login?suspended=1`)
    assert.equal(out.headers.get('set-cookie'), null)
    assert.deepEqual(deleted, ['sessions:u-1'])
  })

  it('attributes via the session cookie when the body carries no user', async () => {
    const { database, deleted } = fakeDatabase({ user: { suspendedAt: new Date() } })
    const asked: string[][] = []
    const out = await gateSuspendedSignIn(requestFor('/sign-in/social'), mintResponse({ body: null }), {
      database,
      sessionUserOf: async (setCookies) => {
        asked.push(setCookies)
        return 'u-1'
      },
    })
    assert.equal(out.status, 403)
    assert.equal(asked.length, 1)
    assert.deepEqual(deleted, ['sessions:u-1'])
  })
})

describe('gateSuspendedSignIn fail closed', () => {
  it('T355-G8a: 500s and revokes by the DB token when the cookie is Better Auth signed+URL-encoded', async () => {
    // Better Auth Set-Cookie is `token.signature` with the signature
    // percent-encoded (+ / =). The sessions table stores only `token`.
    const dbToken = 'abc123'
    const signature = 'q9ReBmzjRTKaDFk+Ht5D+dNGVMD6uWnwoo/aKqdkQwk='
    const cookie = `better-auth.session_token=${encodeURIComponent(`${dbToken}.${signature}`)}; Path=/; HttpOnly`
    const { database, deleted } = fakeDatabase({ user: { suspendedAt: new Date() } })
    const out = await gateSuspendedSignIn(
      requestFor('/sign-in/social'),
      mintResponse({ body: null, cookie }),
      {
        database,
        sessionUserOf: async () => null,
      },
    )
    assert.equal(out.status, 500)
    assert.equal(out.headers.get('set-cookie'), null)
    // No user id is known here — the revoke must come from the minted
    // session's own cookie token (signature stripped), not the signed value.
    assert.deepEqual(deleted, [`sessions:${dbToken}`])
    assert.ok(!deleted.some((row) => row.includes('.')), 'must not delete by the signed cookie value')
  })

  it('T355-G8b: 500s and revokes by user id when the suspension status cannot be read', async () => {
    const { database, deleted } = fakeDatabase({ user: null, selectThrows: true })
    const out = await gateSuspendedSignIn(requestFor('/sign-in/email'), mintResponse(), {
      database,
      sessionUserOf: never,
    })
    assert.equal(out.status, 500)
    assert.equal(out.headers.get('set-cookie'), null)
    assert.deepEqual(deleted, ['sessions:u-1'])
  })

  it('500s and revokes by user id when the user row is missing behind a minted session', async () => {
    const { database, deleted } = fakeDatabase({ user: null })
    const out = await gateSuspendedSignIn(requestFor('/sign-in/email'), mintResponse(), {
      database,
      sessionUserOf: never,
    })
    assert.equal(out.status, 500)
    assert.equal(out.headers.get('set-cookie'), null)
    assert.deepEqual(deleted, ['sessions:u-1'])
  })

  it('500s when the suspension status cannot be read, and still tries the revoke', async () => {
    const { database, deleted } = fakeDatabase({ user: { suspendedAt: new Date() }, selectThrows: true })
    const out = await gateSuspendedSignIn(requestFor('/sign-in/email'), mintResponse(), {
      database,
      sessionUserOf: never,
    })
    assert.equal(out.status, 500)
    assert.equal(out.headers.get('set-cookie'), null)
    // The select threw before any status was known; the session is revoked
    // by user id because the mint cannot be checked.
    assert.deepEqual(deleted, ['sessions:u-1'])
  })

  it('500s when the revocation of a suspended session fails', async () => {
    const { database } = fakeDatabase({ user: { suspendedAt: new Date() }, deleteThrows: true })
    const out = await gateSuspendedSignIn(requestFor('/sign-in/email'), mintResponse(), {
      database,
      sessionUserOf: never,
    })
    assert.equal(out.status, 500)
  })

  it('500s with no database at all', async () => {
    const out = await gateSuspendedSignIn(requestFor('/sign-in/email'), mintResponse(), {
      database: undefined,
      sessionUserOf: never,
    })
    assert.equal(out.status, 500)
  })
})
