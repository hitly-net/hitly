import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHitlyClient } from './hitly-client'

test('decide 500 throws error (not success)', async () => {
  const mockFetch = async (url: string, init?: RequestInit) => {
    if (url.includes('/decide')) {
      return {
        ok: false,
        status: 500,
        json: async () => ({ error: 'Evidence sink append failed (fail-closed): connection timeout' }),
      } as Response
    }
    throw new Error('Unexpected URL')
  }
  globalThis.fetch = mockFetch as typeof fetch

  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  await assert.rejects(
    async () => {
      await client.decide('apr_123', { decision: 'accept' })
    },
    { message: /Evidence sink append failed/ },
  )
})

test('approval 404 throws error', async () => {
  const mockFetch = async (url: string) => {
    if (url.includes('/approvals/')) {
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: 'Not found' }),
      } as Response
    }
    throw new Error('Unexpected URL')
  }
  globalThis.fetch = mockFetch as typeof fetch

  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token', workspaceId: 'ws_123' })
  await assert.rejects(
    async () => {
      await client.approval('apr_other_workspace')
    },
    { message: /Not found/ },
  )
})

test('inbox sends scope=open query param', async () => {
  let capturedUrl: string | undefined
  const mockFetch = async (url: string) => {
    capturedUrl = url
    if (url.includes('/inbox')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [], nextCursor: null }),
      } as Response
    }
    throw new Error('Unexpected URL')
  }
  globalThis.fetch = mockFetch as typeof fetch

  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  await client.inbox({ scope: 'open' })
  assert.ok(capturedUrl?.includes('scope=open'), 'Should include scope=open in query')
})

test('inbox sends nextCursor as cursor on later fetches', async () => {
  let capturedUrl: string | undefined
  const mockFetch = async (url: string) => {
    capturedUrl = url
    if (url.includes('/inbox')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [], nextCursor: null }),
      } as Response
    }
    throw new Error('Unexpected URL')
  }
  globalThis.fetch = mockFetch as typeof fetch

  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  await client.inbox({ scope: 'open', cursor: 'opaque-next-cursor' })
  assert.ok(capturedUrl?.includes('cursor=opaque-next-cursor'), `later fetches must send cursor, got ${capturedUrl}`)
})

test('Temporal PATCH has address/namespace/taskQueue and no token', async () => {
  let capturedBody: string | undefined
  const mockFetch = async (url: string, init?: RequestInit) => {
    if (url.includes('/projects/') && init?.method === 'PATCH') {
      capturedBody = init.body as string
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      } as Response
    }
    throw new Error('Unexpected URL')
  }
  globalThis.fetch = mockFetch as typeof fetch

  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  await client.updateProjectConfig('prj_temporal', {
    address: 'temporal.example.com:7233',
    namespace: 'default',
    taskQueue: 'approvals',
  })
  assert.ok(capturedBody, 'Body should be captured')
  const parsed = JSON.parse(capturedBody)
  assert.equal(parsed.address, 'temporal.example.com:7233')
  assert.equal(parsed.namespace, 'default')
  assert.equal(parsed.taskQueue, 'approvals')
  assert.equal(parsed.token, undefined, 'Temporal config should not have token')
})

test('LangGraph PATCH uses baseUrl/token, not taskQueue', async () => {
  let capturedBody: string | undefined
  const mockFetch = async (url: string, init?: RequestInit) => {
    if (url.includes('/projects/') && init?.method === 'PATCH') {
      capturedBody = init.body as string
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      } as Response
    }
    throw new Error('Unexpected URL')
  }
  globalThis.fetch = mockFetch as typeof fetch

  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  await client.updateProjectConfig('prj_langgraph', {
    baseUrl: 'https://langgraph.example.com',
    token: 'lg_secret_123',
  })
  assert.ok(capturedBody, 'Body should be captured')
  const parsed = JSON.parse(capturedBody)
  assert.equal(parsed.baseUrl, 'https://langgraph.example.com')
  assert.equal(parsed.token, 'lg_secret_123')
  assert.equal(parsed.taskQueue, undefined, 'LangGraph config should not have taskQueue')
  assert.equal(parsed.address, undefined, 'LangGraph config should not have address')
  assert.equal(parsed.namespace, undefined, 'LangGraph config should not have namespace')
})

test('presented() POSTs /api/v1/approvals/:id/presented', async () => {
  let capturedUrl: string | undefined
  let capturedInit: RequestInit | undefined
  const mockFetch = async (url: string, init?: RequestInit) => {
    capturedUrl = url
    capturedInit = init
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: 'apr_123', presentedAt: '2026-10-30T09:00:00.000Z' }),
    } as Response
  }
  globalThis.fetch = mockFetch as typeof fetch

  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  const result = await client.presented('apr_123')
  assert.ok(capturedUrl?.endsWith('/api/v1/approvals/apr_123/presented'), `URL was ${capturedUrl}`)
  assert.equal(capturedInit?.method, 'POST')
  assert.equal(result.presentedAt, '2026-10-30T09:00:00.000Z')
})

test('presented() surfaces server errors so callers can swallow them', async () => {
  const mockFetch = async (_url: string, _init?: RequestInit) => {
    return {
      ok: false,
      status: 500,
      json: async () => ({ error: 'boom' }),
    } as Response
  }
  globalThis.fetch = mockFetch as typeof fetch

  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  await assert.rejects(() => client.presented('apr_123'), { message: /boom/ })
})

test('registerPushToken POSTs /api/v1/push-tokens', async () => {
  let capturedUrl: string | undefined
  let capturedInit: RequestInit | undefined
  const mockFetch = async (url: string, init?: RequestInit) => {
    capturedUrl = url
    capturedInit = init
    return { ok: true, status: 200, json: async () => ({ id: 'ptk_1', created: true }) } as Response
  }
  globalThis.fetch = mockFetch as typeof fetch
  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  await client.registerPushToken('ExponentPushToken[abc]', 'android')
  assert.ok(capturedUrl?.endsWith('/api/v1/push-tokens'), `URL was ${capturedUrl}`)
  assert.equal(capturedInit?.method, 'POST')
  assert.equal(capturedInit?.body, JSON.stringify({ token: 'ExponentPushToken[abc]', platform: 'android' }))
})

test('unregisterPushToken DELETEs /api/v1/push-tokens', async () => {
  let capturedUrl: string | undefined
  let capturedInit: RequestInit | undefined
  const mockFetch = async (url: string, init?: RequestInit) => {
    capturedUrl = url
    capturedInit = init
    return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response
  }
  globalThis.fetch = mockFetch as typeof fetch
  const client = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  await client.unregisterPushToken('ExponentPushToken[abc]')
  assert.ok(capturedUrl?.endsWith('/api/v1/push-tokens'), `URL was ${capturedUrl}`)
  assert.equal(capturedInit?.method, 'DELETE')
  assert.equal(capturedInit?.body, JSON.stringify({ token: 'ExponentPushToken[abc]' }))
})

test('x-hitly-client header carries platform and appVersion when provided', async () => {
  let capturedHeaders: Record<string, string> | undefined
  const mockFetch = async (_url: string, init?: RequestInit) => {
    capturedHeaders = init?.headers as Record<string, string>
    return { ok: true, status: 200, json: async () => ({ id: 'apr_1', presentedAt: null }) } as Response
  }
  globalThis.fetch = mockFetch as typeof fetch

  const client = createHitlyClient({
    baseUrl: 'http://localhost:3001',
    token: 'test-token',
    platform: 'ios',
    appVersion: '2.1.0',
  })
  await client.presented('apr_1')
  assert.equal(capturedHeaders?.['x-hitly-client'], 'hitly-mobile/2.1.0 (ios)')

  // Without platform/appVersion the header is omitted entirely.
  capturedHeaders = undefined
  const plain = createHitlyClient({ baseUrl: 'http://localhost:3001', token: 'test-token' })
  await plain.presented('apr_1')
  assert.equal(capturedHeaders?.['x-hitly-client'], undefined)
})

test('401 on an authenticated call fires onUnauthorized and still rejects', async () => {
  const mockFetch = async (_url: string, init?: RequestInit) => {
    assert.equal((init?.headers as Record<string, string>)?.authorization, 'Bearer test-token')
    return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) } as Response
  }
  globalThis.fetch = mockFetch as typeof fetch

  let fired = 0
  const client = createHitlyClient({
    baseUrl: 'http://localhost:3001',
    token: 'test-token',
    onUnauthorized: () => {
      fired += 1
    },
  })
  await assert.rejects(() => client.workspace(), { message: /Unauthorized/ })
  assert.equal(fired, 1, 'onUnauthorized must fire exactly once for the 401')
})

test('401 without a token (sign-in) does not fire onUnauthorized', async () => {
  const mockFetch = async (_url: string, init?: RequestInit) => {
    assert.equal((init?.headers as Record<string, string>)?.authorization, undefined)
    return { ok: false, status: 401, json: async () => ({ error: 'Invalid email or password' }) } as Response
  }
  globalThis.fetch = mockFetch as typeof fetch

  let fired = 0
  const client = createHitlyClient({
    baseUrl: 'http://localhost:3001',
    onUnauthorized: () => {
      fired += 1
    },
  })
  await assert.rejects(() => client.signIn('a@b.c', 'wrong-password'), { message: /Invalid email or password/ })
  assert.equal(fired, 0, 'bad credentials must not clear a good session')
})

test('non-401 errors on an authenticated call do not fire onUnauthorized', async () => {
  let status = 403
  const mockFetch = async () =>
    ({ ok: false, status, json: async () => ({ error: 'nope' }) }) as unknown as Response
  globalThis.fetch = mockFetch as typeof fetch

  let fired = 0
  const client = createHitlyClient({
    baseUrl: 'http://localhost:3001',
    token: 'test-token',
    onUnauthorized: () => {
      fired += 1
    },
  })
  await assert.rejects(() => client.workspace(), { message: /nope/ })
  status = 500
  await assert.rejects(() => client.workspace(), { message: /nope/ })
  assert.equal(fired, 0, 'only 401 means the session is gone')
})

test('sign-up posts the 13-or-over confirmation with the credentials (#335)', async () => {
  let captured: { url: string; body: Record<string, unknown> } | undefined
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    captured = { url: String(url), body: JSON.parse(String(init?.body)) }
    return {
      ok: true,
      status: 200,
      json: async () => ({ token: 'tok', user: { id: 'usr_1', email: 'ada@example.test' } }),
    } as Response
  }) as typeof fetch

  const client = createHitlyClient({ baseUrl: 'http://localhost:3001' })
  const data = await client.signUp('Ada', 'ada@example.test', 'correct-horse', true)
  assert.equal(data.token, 'tok')
  assert.equal(captured?.url, 'http://localhost:3001/api/auth/sign-up/email')
  assert.deepEqual(captured?.body, {
    name: 'Ada',
    email: 'ada@example.test',
    password: 'correct-horse',
    ageConfirmed: true,
  })
})
