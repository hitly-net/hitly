import { test } from 'node:test'
import assert from 'node:assert/strict'

await import('./test/preload.mjs')

const { openaiAppsChallengeToken, openaiAppsChallengeResponse, OPENAI_APPS_CHALLENGE_ENV } = await import(
  '@/lib/openai-apps-challenge.ts'
)
const { GET } = await import('@/app/.well-known/openai-apps-challenge/route.ts')

/**
 * OpenAI Apps directory domain verification (hitly#330): the marketing site
 * answers GET /.well-known/openai-apps-challenge with the bare
 * HITLY_OPENAI_APPS_CHALLENGE_TOKEN as text/plain, and with 404 when that
 * variable is not configured. The response is built per request, because the
 * token arrives as runtime configuration after the build.
 */

const TOKEN = 'a1b2c3d4e5-openai-challenge-token'

/** Set (or clear) the challenge env var for the duration of `run`. */
async function withEnv(value: string | undefined, run: () => Promise<void>) {
  const had = Object.hasOwn(process.env, OPENAI_APPS_CHALLENGE_ENV)
  const previous = process.env[OPENAI_APPS_CHALLENGE_ENV]
  if (value === undefined) delete process.env[OPENAI_APPS_CHALLENGE_ENV]
  else process.env[OPENAI_APPS_CHALLENGE_ENV] = value
  try {
    await run()
  } finally {
    if (had) process.env[OPENAI_APPS_CHALLENGE_ENV] = previous!
    else delete process.env[OPENAI_APPS_CHALLENGE_ENV]
  }
}

test('a configured token is served verbatim as public text/plain', async () => {
  await withEnv(TOKEN, async () => {
    const response = GET()
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8')
    // Never cached: a stale 200 (previous submission) or a cached 404 would
    // fail OpenAI's check until the cache expired.
    assert.equal(response.headers.get('cache-control'), 'no-store')
    // Byte-for-byte: no trailing newline, no HTML or JSON wrapper.
    assert.equal(await response.text(), TOKEN)
    // Public: no cookie headers, no redirect, nothing session-shaped.
    assert.equal(response.headers.get('set-cookie'), null)
    assert.equal(response.headers.get('location'), null)
  })
})

test('an unconfigured deployment answers 404, not a redirect or the app shell', async () => {
  await withEnv(undefined, async () => {
    const response = GET()
    assert.equal(response.status, 404)
    assert.ok(response.status < 300 || response.status >= 400, 'no redirect: OpenAI does not follow one')
    assert.equal(response.headers.get('location'), null)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(await response.text(), '')
  })
})

test('empty and whitespace-only values count as unconfigured', async () => {
  for (const value of ['', '   ', '\t\n']) {
    await withEnv(value, async () => {
      const response = GET()
      assert.equal(response.status, 404, `value ${JSON.stringify(value)} is treated as unset`)
      assert.equal(await response.text(), '')
    })
  }
})

test('surrounding whitespace is trimmed, inner characters are preserved', async () => {
  assert.equal(openaiAppsChallengeToken({ [OPENAI_APPS_CHALLENGE_ENV]: `  ${TOKEN}\n` }), TOKEN)
  assert.equal(openaiAppsChallengeToken({ [OPENAI_APPS_CHALLENGE_ENV]: TOKEN }), TOKEN)
  assert.equal(openaiAppsChallengeToken({}), undefined)
  const response = openaiAppsChallengeResponse({ [OPENAI_APPS_CHALLENGE_ENV]: ` ${TOKEN} ` })
  assert.equal(response.status, 200)
  assert.equal(await response.text(), TOKEN)
})

test('the route reads the token per request, not at import or build time', async () => {
  // One imported GET, three states: proves the value is read from the
  // environment on every call (a build-time snapshot would stay 404).
  await withEnv(undefined, async () => {
    const unset = GET()
    assert.equal(unset.status, 404)
    await unset.text()
  })
  await withEnv(TOKEN, async () => {
    const configured = GET()
    assert.equal(configured.status, 200)
    assert.equal(await configured.text(), TOKEN)
  })
  await withEnv(undefined, async () => {
    const after = GET()
    assert.equal(after.status, 404)
    await after.text()
  })
})

test('the route handler and the library response agree', async () => {
  await withEnv(TOKEN, async () => {
    assert.equal(await GET().text(), await openaiAppsChallengeResponse().text())
    assert.equal(await GET().text(), TOKEN)
  })
})
