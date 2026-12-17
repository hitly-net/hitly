/**
 * Signed-out deep links (hitly#353): the proxy is the single producer of the
 * `next` parameter for signed-out page requests, and it must carry the full
 * destination — path AND query string (e.g. /inbox?workspaceId=…) — so the
 * destination survives the sign-in round trip. Unsafe `next` values are
 * rejected where they are honoured (lib/safe-return.test.ts); the proxy only
 * ever produces same-site paths because they come from its own URL.
 * Run with: yarn test
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { proxy } from '../proxy'

function signedOut(url: string) {
  return proxy(new NextRequest(`http://localhost:3001${url}`))
}

function withSession(url: string) {
  return proxy(
    new NextRequest(`http://localhost:3001${url}`, {
      headers: { cookie: 'better-auth.session_token=token-value' },
    }),
  )
}

function locationOf(response: Response): URL {
  const location = response.headers.get('location')
  assert.ok(location, 'redirect carries a Location header')
  return new URL(location)
}

describe('signed-out login redirect keeps the full return URL', () => {
  it('redirects a signed-out protected page to /login', () => {
    const response = signedOut('/inbox')
    assert.equal(response.status, 307)
    const location = locationOf(response)
    assert.equal(location.pathname, '/login')
  })

  it('preserves the query string in next (workspaceId deep link)', () => {
    const response = signedOut('/inbox?workspaceId=abc123')
    const location = locationOf(response)
    assert.equal(location.pathname, '/login')
    assert.equal(location.searchParams.get('next'), '/inbox?workspaceId=abc123')
  })

  it('preserves multi-parameter queries', () => {
    const response = signedOut('/inbox?workspaceId=abc123&focus=notes')
    assert.equal(
      locationOf(response).searchParams.get('next'),
      '/inbox?workspaceId=abc123&focus=notes',
    )
  })

  it('sets next to the bare pathname when there is no query', () => {
    const response = signedOut('/settings/workspace')
    assert.equal(locationOf(response).searchParams.get('next'), '/settings/workspace')
  })

  it('passes signed-in requests through without a redirect', () => {
    const response = withSession('/inbox?workspaceId=abc123')
    assert.notEqual(response.status, 307)
    assert.equal(response.headers.get('location'), null)
  })
})
