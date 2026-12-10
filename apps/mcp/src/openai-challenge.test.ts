import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startHarness } from './test-helpers.ts'
import { OPENAI_APPS_CHALLENGE_PATH } from './server.ts'

/**
 * OpenAI Apps directory domain verification (hitly#330): the MCP server serves
 * the portal's challenge token at GET /.well-known/openai-apps-challenge as
 * plain text, unauthenticated and outside the rate limiter, so a submission to
 * the ChatGPT directory can prove it owns mcp.hitly.net. An unconfigured
 * deployment answers 404 — never a redirect, which OpenAI would not follow —
 * and the token never reaches the request log.
 */

const SENTINEL = 'challenge-tok_9f2b41c7-OpenAI-Apps-directory'

test('a configured challenge token is served as plain text, unauthenticated', async () => {
  const h = await startHarness({ env: { HITLY_OPENAI_APPS_CHALLENGE_TOKEN: SENTINEL } })
  try {
    const res = await fetch(`${h.url}${OPENAI_APPS_CHALLENGE_PATH}`)
    assert.equal(res.status, 200)
    // OpenAI compares the body verbatim, so text/plain and no wrapper matter.
    assert.equal(res.headers.get('content-type'), 'text/plain; charset=utf-8')
    assert.equal(await res.text(), SENTINEL)
    // Runtime configuration: a cached 404 or a stale token would fail verification.
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.equal(res.headers.get('location'), null, 'never a redirect')
    // The token is a credential: it must not appear in the request log.
    assert.ok(!h.logs.join('\n').includes(SENTINEL), 'logs carry no token')
  } finally {
    await h.close()
  }
})

test('whitespace around the configured token is trimmed, nothing is appended', async () => {
  const h = await startHarness({ env: { HITLY_OPENAI_APPS_CHALLENGE_TOKEN: `  ${SENTINEL}\n` } })
  try {
    const res = await fetch(`${h.url}${OPENAI_APPS_CHALLENGE_PATH}`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), SENTINEL)
  } finally {
    await h.close()
  }
})

test('unset or blank configuration answers 404, with no token and no redirect', async () => {
  for (const value of [undefined, '', '   ']) {
    const h = await startHarness({ env: value === undefined ? {} : { HITLY_OPENAI_APPS_CHALLENGE_TOKEN: value } })
    try {
      const res = await fetch(`${h.url}${OPENAI_APPS_CHALLENGE_PATH}`)
      assert.equal(res.status, 404, `${JSON.stringify(value)} is treated as unconfigured`)
      assert.ok(res.status < 300 || res.status >= 400, 'no redirect to the docs or the app')
      assert.equal(res.headers.get('location'), null)
      assert.ok(!(await res.text()).includes(SENTINEL))
    } finally {
      await h.close()
    }
  }
})

test('only GET is answered; other methods fall through to 404', async () => {
  const h = await startHarness({ env: { HITLY_OPENAI_APPS_CHALLENGE_TOKEN: SENTINEL } })
  try {
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
      const res = await fetch(`${h.url}${OPENAI_APPS_CHALLENGE_PATH}`, { method })
      assert.equal(res.status, 404, `${method} is not the challenge route`)
    }
  } finally {
    await h.close()
  }
})

test('the route is independent of the protected-resource metadata config', async () => {
  // No HITLY_MCP_PUBLIC_URL: the metadata route is off, the challenge route is not.
  const off = await startHarness({ env: { HITLY_OPENAI_APPS_CHALLENGE_TOKEN: SENTINEL } })
  try {
    assert.equal((await fetch(`${off.url}/.well-known/oauth-protected-resource`)).status, 404)
    const challenge = await fetch(`${off.url}${OPENAI_APPS_CHALLENGE_PATH}`)
    assert.equal(challenge.status, 200)
    assert.equal(await challenge.text(), SENTINEL)
  } finally {
    await off.close()
  }
})

test('serving the challenge leaves the rest of the server unchanged', async () => {
  const h = await startHarness({ env: { HITLY_OPENAI_APPS_CHALLENGE_TOKEN: SENTINEL, HITLY_MCP_PUBLIC_URL: 'https://mcp.hitly.net' } })
  try {
    assert.equal((await fetch(`${h.url}${OPENAI_APPS_CHALLENGE_PATH}`)).status, 200)
    assert.equal((await fetch(`${h.url}/healthz`)).status, 200)
    const unauthenticated = await fetch(`${h.url}/mcp`, { method: 'POST', body: '{}' })
    assert.equal(unauthenticated.status, 401)
    assert.match(unauthenticated.headers.get('www-authenticate') ?? '', /resource_metadata="/)
  } finally {
    await h.close()
  }
})
