import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { HitlyMastraFactoryPlugin } from './index.ts'
import type { HitlyPluginOptions } from './index.ts'
import type { HitlyClientLike } from './gates.ts'
import { RESUME_PATH, METADATA_KEYS } from './gates.ts'
import { HitlyConnectionRegistry, parseEnvFallback } from './connections.ts'
import { signBody, HEADER_SIGNATURE, HEADER_TIMESTAMP, HEADER_EVENT_ID, HEADER_KEY_ID } from '@hitly/plugin-http'
import { parseRuntimeConfig } from './config.ts'
import { applyDecision } from './apply.ts'
import type { Gate } from './types.ts'
import { createMemoryGateStateStore, gateStateKey, type GateStateStore } from './gate-state.ts'
import { createMemoryCbTokenStore, type CbTokenStore } from './cb-tokens.ts'

const baseEnv = {
  HITLY_API_URL: 'https://hitly.example.com',
  HITLY_API_KEY: 'hk_test_1',
  HITLY_PROJECT_ID: 'proj-1',
  HITLY_PUBLIC_URL: 'https://factory.example.com',
  HITLY_WEBHOOK_SIGNING_SECRETS: 'whsec_a',
}

type FakeApproval = {
  id: string
  status: string
  decision: string | null
  metadata: Record<string, unknown>
  reason?: string
}

function fakeClient(): HitlyClientLike & {
  created: Array<{ body: unknown; key: string }>
  approvals: Record<string, FakeApproval> | null
  pending: FakeApproval[] | null
  remoteConfig: { gates: Record<Gate, boolean>; mergeAfterAccept: boolean } | null
  acked: string[]
  unreachable: boolean
} {
  const created: Array<{ body: unknown; key: string }> = []
  const state = {
    created,
    approvals: null as Record<string, FakeApproval> | null,
    pending: null as FakeApproval[] | null,
    remoteConfig: null as { gates: Record<Gate, boolean>; mergeAfterAccept: boolean } | null,
    acked: [] as string[],
    unreachable: false,
    createApproval: async (body: Record<string, unknown>, idempotencyKey: string) => {
      if (state.unreachable) throw new Error('hitly unreachable')
      created.push({ body, key: idempotencyKey })
      return { id: `apv_${created.length}`, status: 'pending' }
    },
    getApproval: async (id: string) => {
      if (state.unreachable) throw new Error('hitly unreachable')
      const approval = state.approvals?.[id]
      if (!approval) throw Object.assign(new Error('not found'), { status: 404 })
      return approval
    },
    listPending: async () => {
      if (state.unreachable) throw new Error('hitly unreachable')
      return state.pending ?? []
    },
    getIntegrationConfig: async () => {
      if (state.unreachable) throw new Error('hitly unreachable')
      return state.remoteConfig ?? { gates: { plan: true, review: true, ask_user: true }, mergeAfterAccept: false }
    },
    ackResume: async (id: string) => {
      if (state.unreachable) throw new Error('hitly unreachable')
      state.acked.push(id)
    },
  }
  return state
}

const fakeSeams = {
  resolveSessionTarget: () => ({
    sessionId: 'sess-1',
    threadId: 'thread-1',
    orgId: 'org_1',
    userId: 'user_1',
    factoryProjectId: 'fproj_1',
  }),
}

function toolEvent(toolName: string, input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const requestContext = { get: (_k: string) => undefined }
  return {
    args: {
      toolContext: { toolName, input, context: requestContext, toolCallId: 'tc-1', ...extra },
      requestContext,
    },
  }
}

function makePlugin(options: { env?: Record<string, string | undefined>; gates?: Record<string, boolean> } = {}) {
  const client = fakeClient()
  const config = parseRuntimeConfig(options.env ?? baseEnv)
  const plugin = new HitlyMastraFactoryPlugin({
    config,
    client,
    seams: fakeSeams,
    ...(options.gates ? { gateOverrides: options.gates as never } : {}),
  })
  return { plugin, client }
}

test('integration id is stable and namespaced', () => {
  const { plugin } = makePlugin()
  assert.equal(plugin.id, 'hitly')
})

test('routes(ctx) registers the resume endpoint at the documented path', () => {
  const { plugin } = makePlugin()
  const routes = plugin.routes!({} as never)
  assert.equal(routes.length >= 1, true)
  assert.equal(routes.some((r) => r.path === '/custom/integrations/hitly/resume'), true)
  // `/api` is reserved by @mastra/server (1.85+): mounting there crashes the host.
  assert.equal(routes.some((r) => r.path.startsWith('/api')), false)
})

test('submit_plan tool call opens a plan approval with gate metadata and create-once key', async () => {
  const { plugin, client } = makePlugin()
  const { args } = toolEvent('submit_plan', { plan: 'do the thing' })
  await plugin.postToolObserver!(args as never)
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 1)
  const { body, key } = client.created[0]!
  const payload = body as Record<string, unknown>
  const meta = payload.metadata as Record<string, string>
  assert.equal(payload.plugin, 'mastra-factory')
  assert.equal(meta['net.hitly/gate'], 'plan')
  assert.equal(meta['net.hitly/factory/session-id'], 'sess-1')
  assert.equal(meta['net.hitly/factory/tool-call-id'], 'tc-1')
  assert.equal(typeof payload.resumeUrl, 'string')
  assert.match(String(payload.resumeUrl), /^https:\/\/factory\.example\.com\/custom\/integrations\/hitly\/resume\/fproj_1$/)
  assert.match(key, /sess-1.*tc-1/)
  // Per-request callback bearer: HITLy echoes this back on the resume callback.
  assert.equal(typeof payload.cbAuthToken, 'string')
  assert.ok(String(payload.cbAuthToken).length >= 32)
})

test('same tool call observed twice creates only ONE approval (in-process dedupe + create-once key)', async () => {
  const { plugin, client } = makePlugin()
  const { args } = toolEvent('submit_plan', { plan: 'x' })
  await plugin.postToolObserver!(args as never)
  await plugin.drainObserverQueue()
  await plugin.postToolObserver!(args as never)
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 1)
})

test('factory_record_review_verdict opens a review approval carrying the head SHA when known', async () => {
  const { plugin, client } = makePlugin()
  const { args } = toolEvent('factory_record_review_verdict', { verdict: 'approve' }, { output: { headSha: 'abc123', prUrl: 'https://github.com/hitly-net/hitly/pull/1' } })
  await plugin.postToolObserver!(args as never)
  await plugin.drainObserverQueue()
  const payload = client.created[0]!.body as { metadata: Record<string, string> }
  assert.equal(payload.metadata['net.hitly/gate'], 'review')
  assert.equal(payload.metadata['net.hitly/factory/head-sha'], 'abc123')
  assert.equal(payload.metadata['net.hitly/factory/pr-url'], 'https://github.com/hitly-net/hitly/pull/1')
})

test('ask_user opens an ask_user approval with the question in the prompt', async () => {
  const { plugin, client } = makePlugin()
  const { args } = toolEvent('ask_user', { question: 'Which API version?', options: [{ label: 'v1' }, { label: 'v2' }] })
  await plugin.postToolObserver!(args as never)
  await plugin.drainObserverQueue()
  const payload = client.created[0]!.body as Record<string, unknown>
  const meta = payload.metadata as Record<string, string>
  assert.equal(meta['net.hitly/gate'], 'ask_user')
  assert.match(String(payload.contextMarkdown ?? payload.prompt ?? ''), /Which API version\?/)
})

test('non-gate tools open nothing', async () => {
  const { plugin, client } = makePlugin()
  for (const tool of ['execute_command', 'view', 'write_file', 'web_search']) {
    const { args } = toolEvent(tool)
    await plugin.postToolObserver!(args as never)
    await plugin.drainObserverQueue()
  }
  assert.equal(client.created.length, 0)
})

test('failed tool calls (error) open nothing — a crashed gate tool is not a gate', async () => {
  const { plugin, client } = makePlugin()
  const requestContext = { get: () => undefined }
  await plugin.postToolObserver!({
    toolContext: { toolName: 'submit_plan', input: {}, error: new Error('boom'), context: requestContext, toolCallId: 'tc-1' },
    requestContext,
  } as never)
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 0)
})

test('disabled gate tools open nothing (env toggle)', async () => {
  const { plugin, client } = makePlugin({ env: { ...baseEnv, HITLY_GATE_PLAN: 'false' } })
  const { args } = toolEvent('submit_plan', { plan: 'x' })
  await plugin.postToolObserver!(args as never)
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 0)
})

test('observer failures never throw into the tool pipeline (Factory catches, we double-guard)', async () => {
  const client = { createApproval: async () => { throw new Error('hitly down') } } as unknown as HitlyClientLike
  const plugin = new HitlyMastraFactoryPlugin({ config: parseRuntimeConfig(baseEnv), client, seams: fakeSeams })
  const { args } = toolEvent('submit_plan', { plan: 'x' })
  await assert.doesNotReject(() => Promise.resolve(plugin.postToolObserver!(args as never)))
})

// ---------------------------------------------------------------------------
// Restart reconciliation: approvals opened before a Factory restart must be
// re-adopted from HITLy's authoritative feed and their decisions applied.
// ---------------------------------------------------------------------------

const SEED_METADATA = {
  'net.hitly/gate': 'plan',
  'net.hitly/factory/session-id': 'sess-1',
  'net.hitly/factory/tool-call-id': 'tc-1',
  'net.hitly/factory/org-id': 'org_1',
  'net.hitly/factory/user-id': 'user_1',
}

test('decisions made while the Factory was down are applied on the first reconcile tick', async () => {
  const parked: Array<Record<string, unknown>> = []
  const client = {
    createApproval: async () => ({ id: 'unused', status: 'pending' }),
    listPending: async () => [{ id: 'apv_pre_restart', status: 'pending', decision: null, metadata: SEED_METADATA }],
    getApproval: async (id: string) => ({ id, status: 'decided', decision: 'accept', metadata: SEED_METADATA }),
  }
  const plugin = new HitlyMastraFactoryPlugin({
    config: parseRuntimeConfig(baseEnv),
    client: client as unknown as HitlyPluginOptions['client'],
    seams: fakeSeams,
    applySeams: {
      answerParked: async (args) => void parked.push(args as unknown as Record<string, unknown>),
      signalSession: async () => {},
    },
  })
  const tick = await plugin.reconcileNow()
  assert.equal(tick.applied, 1)
  assert.equal(parked.length, 1)
  assert.equal(parked[0]!.decision, 'approve')
  assert.equal(parked[0]!.sessionId, 'sess-1')
  assert.equal(parked[0]!.toolCallId, 'tc-1')
  // Closed after apply: the next tick must not re-answer the parked call.
  const second = await plugin.reconcileNow()
  assert.equal(second.applied, 0)
  assert.equal(parked.length, 1)
})

test('a second process re-converging a failed_resume row counts it delivered, acks it, and stops replaying', async () => {
  // The B4 loop: process A converged the decision (or the "lost" callback
  // actually landed), but the HITLy row stayed failed_resume. Process B
  // re-seeds it, answerParkedCall throws "Nothing is waiting on that tool
  // call any more" — previously a permanent error loop. Now: delivered.
  const parked: unknown[] = []
  const acked: string[] = []
  const client = {
    createApproval: async () => ({ id: 'unused', status: 'pending' }),
    listPending: async () => [{ id: 'apv_fr', status: 'failed_resume', decision: 'accept', metadata: SEED_METADATA }],
    getApproval: async (id: string) => ({ id, status: 'failed_resume', decision: 'accept', metadata: SEED_METADATA }),
    ackResume: async (id: string) => void acked.push(id),
  }
  const plugin = new HitlyMastraFactoryPlugin({
    config: parseRuntimeConfig(baseEnv),
    client: client as unknown as HitlyPluginOptions['client'],
    seams: fakeSeams,
    applySeams: {
      answerParked: async () => {
        parked.push(1)
        throw new Error('Nothing is waiting on that tool call any more: the run that asked has ended or it was already answered.')
      },
      signalSession: async () => {},
    },
  })
  const first = await plugin.reconcileNow()
  assert.equal(first.applied, 1)
  assert.equal(first.errors, 0)
  assert.deepEqual(acked, ['apv_fr'])
  const second = await plugin.reconcileNow()
  assert.equal(second.applied, 0)
  assert.equal(parked.length, 1)
})

test('seeded gate-less or identity-less rows are skipped, never applied', async () => {
  const parked: unknown[] = []
  const client = {
    createApproval: async () => ({ id: 'unused', status: 'pending' }),
    listPending: async () => [
      { id: 'apv_nogate', status: 'pending', decision: null, metadata: { 'net.hitly/factory/session-id': 'sess-1' } },
      { id: 'apv_noident', status: 'pending', decision: null, metadata: { 'net.hitly/gate': 'plan' } },
    ],
    getApproval: async (id: string) => ({ id, status: 'decided', decision: 'accept', metadata: {} }),
  }
  const plugin = new HitlyMastraFactoryPlugin({
    config: parseRuntimeConfig(baseEnv),
    client: client as unknown as HitlyPluginOptions['client'],
    seams: fakeSeams,
    applySeams: { answerParked: async () => void parked.push(1), signalSession: async () => {} },
  })
  await plugin.reconcileNow()
  assert.equal(parked.length, 0)
})

// ---------------------------------------------------------------------------
// Server-subpath purity: apps/app must never need @mastra/* installed.
// ---------------------------------------------------------------------------

test('server subpath module graph contains zero @mastra imports', () => {
  const srcDir = dirname(new URL(import.meta.url).pathname)
  const seen = new Set<string>()
  const queue = ['server.ts']
  while (queue.length > 0) {
    const file = queue.shift()!
    if (seen.has(file)) continue
    seen.add(file)
    const source = readFileSync(join(srcDir, file), 'utf8')
    const importers = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!)
    for (const specifier of importers) {
      assert.equal(specifier.startsWith('@mastra/'), false, `${file} imports ${specifier} — server subpath must stay @mastra-free`)
      if (specifier.startsWith('.')) {
        const rel = resolve(dirname(join(srcDir, file)), specifier)
        const candidates = [`${rel}.ts`, `${rel}/index.ts`]
        for (const candidate of candidates) {
          try {
            readFileSync(candidate, 'utf8')
            queue.push(candidate.slice(srcDir.length + 1))
          } catch {
            /* not a local module file */
          }
        }
      }
    }
  }
  assert.equal(seen.has('server.ts'), true)
})

// ─── Registry mode: per-factory HITLy connections (#211) ─────────────────────

const FACTORY_BASE_URL = 'https://hitly.factory.example'
const FACTORY_API_KEY = 'htl_factory'
const FACTORY_PROJECT_ID = 'prj_factory'
const FACTORY_SECRET = 'whsec_factory'

function makeRegistry(opts: { envConfig?: ReturnType<typeof parseRuntimeConfig> | null; envFallback?: string; projects?: Array<{ id: string; orgId: string; name: string }> } = {}) {
  const settingsRows = new Map<string, unknown>()
  const directoryRows: Array<{ orgId: string; targetKey: string; data: unknown }> = []
  const clients = new Map<string, ReturnType<typeof fakeClient>>()
  const registry = new HitlyConnectionRegistry({
    settings: {
      get: async (orgId: string, userId: string) => (settingsRows.get(`${orgId}|${userId}`) ?? null) as never,
      save: async (orgId: string, userId: string, config: unknown) => {
        settingsRows.set(`${orgId}|${userId}`, config)
      },
    } as never,
    directory: {
      create: async (row: { orgId: string; targetKey: string; data: unknown }) => {
        const record = { id: `sub_${directoryRows.length + 1}`, ...row }
        directoryRows.push(record)
        return { id: record.id }
      },
      listByTarget: async (targetKey: string) => directoryRows.filter((r) => r.targetKey === targetKey),
      delete: async (id: string) => {
        const i = directoryRows.findIndex((r) => r.id === id)
        if (i >= 0) directoryRows.splice(i, 1)
      },
      deleteWhere: async (where: { orgId: string; targetKey?: string }) => {
        for (let i = directoryRows.length - 1; i >= 0; i--) {
          const row = directoryRows[i]!
          if (row.orgId === where.orgId && (!where.targetKey || row.targetKey === where.targetKey)) directoryRows.splice(i, 1)
        }
      },
    } as never,
    projects: {
      listAll: async () => opts.projects ?? [{ id: 'fproj_1', orgId: 'org_1', name: 'Primary' }],
    } as never,
    envConfig: opts.envConfig ?? null,
    envFallback: parseEnvFallback(opts.envFallback),
    clientFactory: (config) => {
      const key = `${config.hitlyBaseUrl}|${config.hitlyApiKey}|${config.projectId}`
      let client = clients.get(key)
      if (!client) {
        client = fakeClient()
        clients.set(key, client)
      }
      return client
    },
  })
  return { registry, clients, settingsRows, directoryRows }
}

function makeRegistryPlugin(opts: { useEnvConfig?: boolean; envFallback?: string; projects?: Array<{ id: string; orgId: string; name: string }>; cbTokenStore?: CbTokenStore } = {}) {
  const config = parseRuntimeConfig(baseEnv)
  const { registry, clients, settingsRows, directoryRows } = makeRegistry({
    // In production createHitlyIntegration always passes the deployment env
    // config (publicBaseUrl is a deployment fact, never per-factory).
    envConfig: config,
    envFallback: opts.envFallback,
    projects: opts.projects,
  })
  const globalClient = fakeClient()
  const parked: Array<Record<string, unknown>> = []
  const signals: Array<Record<string, unknown>> = []
  const logs: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = []
  const buildPlugin = (cbTokenStore?: CbTokenStore) =>
    new HitlyMastraFactoryPlugin({
      config,
      client: globalClient,
      seams: fakeSeams,
      registry,
      cbTokenStore: cbTokenStore ?? opts.cbTokenStore,
      applySeams: {
        answerParked: async (args) => {
          parked.push(args as unknown as Record<string, unknown>)
        },
        deliverSignal: async (args) => {
          signals.push(args as unknown as Record<string, unknown>)
        },
      },
      log: (level, message, meta) => {
        logs.push({ level, message, meta })
      },
    })
  let plugin = buildPlugin()
  // Simulated restart: a fresh plugin instance (all in-process state lost)
  // over the same registry, clients and — when supplied — the same durable
  // token store, which stands in for host integration storage (#224).
  const restart = (cbTokenStore?: CbTokenStore) => {
    plugin = buildPlugin(cbTokenStore)
    return plugin
  }
  const factoryClient = () => clients.get(`${FACTORY_BASE_URL}|${FACTORY_API_KEY}|${FACTORY_PROJECT_ID}`)
  const envClient = () => clients.get(`${baseEnv.HITLY_API_URL}|${baseEnv.HITLY_API_KEY}|${baseEnv.HITLY_PROJECT_ID}`)
  const connect = () =>
    registry.save('org_1', 'user_1', 'fproj_1', {
      hitlyBaseUrl: FACTORY_BASE_URL,
      hitlyApiKey: FACTORY_API_KEY,
      projectId: FACTORY_PROJECT_ID,
      webhookSigningSecret: FACTORY_SECRET,
    })
  const resumeRoute = () => plugin.routes!({} as never).find((r) => r.path === `${RESUME_PATH}/:factoryProjectId`)!
  return { plugin, globalClient, registry, clients, settingsRows, directoryRows, parked, signals, logs, factoryClient, envClient, connect, resumeRoute, restart }
}

async function openPlanApproval(t: ReturnType<typeof makeRegistryPlugin>) {
  const { args } = toolEvent('submit_plan', { plan: 'per-factory plan' })
  await t.plugin.postToolObserver!(args as never)
  await t.plugin.drainObserverQueue()
}

function resumeRequest(
  body: Record<string, unknown>,
  opts: { secret?: string; bearer?: string | null; eventId?: string; factoryProjectId?: string | null } = {},
) {
  const rawBody = JSON.stringify(body)
  const timestamp = Math.floor(Date.now() / 1000)
  const headers = new Headers({ 'content-type': 'application/json' })
  if (opts.bearer !== null) headers.set('authorization', `Bearer ${opts.bearer ?? (body.cbAuthToken as string)}`)
  headers.set(HEADER_TIMESTAMP, String(timestamp))
  headers.set(HEADER_SIGNATURE, signBody(opts.secret ?? FACTORY_SECRET, timestamp, rawBody))
  headers.set(HEADER_EVENT_ID, opts.eventId ?? (body.event_id as string) ?? 'evt_r1')
  headers.set(HEADER_KEY_ID, 'key_1')
  // factoryProjectId: null = legacy bare resume URL, string = :factoryProjectId route.
  const path = opts.factoryProjectId === null ? RESUME_PATH : `${RESUME_PATH}/${opts.factoryProjectId ?? 'fproj_1'}`
  return new Request(`https://factory.example.com${path}`, { method: 'POST', headers, body: rawBody })
}

function planAuthorityMetadata(factoryProjectId = 'fproj_1'): Record<string, unknown> {
  return {
    [METADATA_KEYS.gate]: 'plan',
    [METADATA_KEYS.sessionId]: 'sess-1',
    [METADATA_KEYS.toolCallId]: 'tc-1',
    [METADATA_KEYS.projectId]: factoryProjectId,
  }
}

test('registry: connected factory opens on its OWN HITLy client with a per-factory resumeUrl', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  await openPlanApproval(t)
  assert.equal(t.globalClient.created.length, 0, 'global client must stay unused in registry mode')
  const fc = t.factoryClient()!
  assert.equal(fc.created.length, 1)
  const payload = fc.created[0]!.body as Record<string, unknown>
  // resumeUrl points at the plugin's OWN resume endpoint on the Factory's
  // public URL — with the factory's id as a path segment (#211).
  assert.equal(payload.resumeUrl, `https://factory.example.com${RESUME_PATH}/fproj_1`)
})

test('registry: factory with no connection and no env fallback opens NOTHING', async () => {
  const t = makeRegistryPlugin()
  await openPlanApproval(t)
  assert.equal(t.globalClient.created.length, 0)
  assert.equal(t.clients.size, 0)
  assert.equal(t.logs.some((l) => l.level === 'warn' && /no connection for factory/i.test(l.message)), true)
})

test('registry: env-fallback factory uses the deployment env credentials', async () => {
  const t = makeRegistryPlugin({ useEnvConfig: true, envFallback: 'fproj_1' })
  await openPlanApproval(t)
  const ec = t.envClient()!
  assert.equal(ec.created.length, 1)
  const payload = ec.created[0]!.body as Record<string, unknown>
  assert.equal(String(payload.resumeUrl).endsWith(`${RESUME_PATH}/fproj_1`), true)
})

test('registry: resume callback verifies with THAT connection\u2019s secret and dispatches the decision', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  const created = fc.created[0]!
  const body = created.body as Record<string, unknown>
  fc.approvals = {
    apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() },
  }
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_1', type: 'decided', cbAuthToken: body.cbAuthToken }),
  )
  assert.equal(res.status, 200)
  assert.equal(t.parked.length, 1)
  assert.equal(t.parked[0]!.decision, 'approve')
  assert.equal(t.parked[0]!.sessionId, 'sess-1')
})

test('registry: callback signed with the WRONG factory secret is rejected 401', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  fc.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() } }
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_1', type: 'decided', cbAuthToken: body.cbAuthToken }, { secret: 'whsec_other_factory' }),
  )
  assert.equal(res.status, 401)
  assert.equal(t.parked.length, 0)
})

test('registry: resume for an unknown factory project is 404', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_1', type: 'decided', cbAuthToken: 'tok' }, { factoryProjectId: 'fproj_unknown' }),
  )
  assert.equal(res.status, 404)
  assert.equal(t.parked.length, 0)
})

test('registry: cross-factory approval (metadata belongs to another factory) is rejected, never dispatched', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  fc.approvals = {
    apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata('fproj_some_other_factory') },
  }
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_1', type: 'decided', cbAuthToken: body.cbAuthToken }),
  )
  assert.equal(res.status, 404)
  assert.equal(t.parked.length, 0)
})

test('registry: duplicate event id is applied once', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  fc.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() } }
  const event = { id: 'apv_1', event_id: 'evt_dup', type: 'decided', cbAuthToken: body.cbAuthToken }
  const first = await t.resumeRoute().handler(resumeRequest(event))
  const second = await t.resumeRoute().handler(resumeRequest(event))
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.equal(t.parked.length, 1)
})

// ─── Resume bearer tokens survive a restart (#224) ───────────────────────────
//
// The per-approval cbAuthToken is verified at callback time. Before #224 it
// lived only in a process-local map, so a plugin/host restart turned every
// decision callback (and HITLy's Retry Resume) into a 401. The hash is now
// recorded in the CbTokenStore, which the host wires to durable integration
// storage; a shared store across two plugin instances simulates that
// durability across a restart.

test('registry: decision callback with the original bearer authenticates after a restart', async () => {
  const durable = createMemoryCbTokenStore() // stands in for host integration storage
  const t = makeRegistryPlugin({ cbTokenStore: durable })
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  fc.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() } }
  t.restart() // fresh instance: all in-process maps lost, durable store kept
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_after_restart', type: 'decided', cbAuthToken: body.cbAuthToken }),
  )
  assert.equal(res.status, 200)
  assert.equal(t.parked.length, 1)
  assert.equal(t.parked[0]!.decision, 'approve')
  assert.equal(t.parked[0]!.sessionId, 'sess-1')
})

test('registry: without a durable token store the restarted plugin fails the bearer closed', async () => {
  const t = makeRegistryPlugin() // default store is process-local — it dies with the process
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  fc.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() } }
  t.restart() // fresh default store: the token was never recorded durably
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_after_restart', type: 'decided', cbAuthToken: body.cbAuthToken }),
  )
  assert.equal(res.status, 401)
  assert.equal(t.parked.length, 0)
})

test('registry: missing bearer is still rejected 401 after a restart', async () => {
  const durable = createMemoryCbTokenStore()
  const t = makeRegistryPlugin({ cbTokenStore: durable })
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  fc.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() } }
  t.restart()
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_no_bearer', type: 'decided' }, { bearer: null }),
  )
  assert.equal(res.status, 401)
  assert.equal(t.parked.length, 0)
})

test('registry: wrong bearer is rejected 401 after a restart even with the durable store', async () => {
  const durable = createMemoryCbTokenStore()
  const t = makeRegistryPlugin({ cbTokenStore: durable })
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  fc.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() } }
  t.restart()
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_wrong_bearer', type: 'decided' }, { bearer: `not-${body.cbAuthToken}` }),
  )
  assert.equal(res.status, 401)
  assert.equal(t.parked.length, 0)
})

test('registry: disconnect stops new asks immediately', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  await t.registry.disconnect('org_1', 'fproj_1')
  await openPlanApproval(t)
  assert.equal(t.globalClient.created.length, 0)
  assert.equal(t.factoryClient()?.created.length ?? 0, 0)
})

// ─── Registry mode: resume must never fall back to env secrets (#223) ────────

type StatusRow = { lastCallbackAt?: string | null; lastError?: string | null }
const statusRowOf = (t: ReturnType<typeof makeRegistryPlugin>) =>
  t.settingsRows.get('org_1|factory:fproj_1') as StatusRow

test('registry: resume verifies with the SAVED secret when the directory row is gone and env fallback covers the factory (#223)', async () => {
  const t = makeRegistryPlugin({ envFallback: 'all' })
  await t.connect()
  await openPlanApproval(t)
  // The non-secret reverse-lookup index is lost; the encrypted Settings row
  // remains. Env fallback covers this factory — it must NOT win.
  t.directoryRows.length = 0
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  fc.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() } }
  const claim = { id: 'apv_1', event_id: 'evt_env', type: 'decided', cbAuthToken: body.cbAuthToken }
  const envSigned = await t.resumeRoute().handler(resumeRequest(claim, { secret: baseEnv.HITLY_WEBHOOK_SIGNING_SECRETS }))
  assert.equal(envSigned.status, 401, 'deployment env secrets must not authenticate a saved connection')
  const savedSigned = await t.resumeRoute().handler(resumeRequest({ ...claim, event_id: 'evt_saved' }))
  assert.equal(savedSigned.status, 200)
  assert.equal(t.parked.length, 1)
  const row = statusRowOf(t)
  assert.ok(row.lastCallbackAt, 'the delivered callback stamps Last callback')
  assert.equal(row.lastError, null, 'a successful callback clears the earlier rejection')
})

test('registry: callback to the bare resume URL resolves the saved connection from body metadata (#223)', async () => {
  const t = makeRegistryPlugin({ envFallback: 'all' })
  await t.connect()
  await openPlanApproval(t)
  t.directoryRows.length = 0
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  fc.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() } }
  const bareRoute = () => t.plugin.routes!({} as never).find((r) => r.path === RESUME_PATH)!
  // HITLy echoes the approval's gate metadata on the callback: that names the
  // factory, so the registry (never the env config) must resolve it.
  const claim = { id: 'apv_1', event_id: 'evt_bare', type: 'decided', cbAuthToken: body.cbAuthToken, metadata: planAuthorityMetadata() }
  const envSigned = await bareRoute().handler(resumeRequest(claim, { secret: baseEnv.HITLY_WEBHOOK_SIGNING_SECRETS, factoryProjectId: null }))
  assert.equal(envSigned.status, 401, 'even on the legacy URL, env secrets never authenticate a known factory')
  const savedSigned = await bareRoute().handler(resumeRequest({ ...claim, event_id: 'evt_bare_ok' }, { factoryProjectId: null }))
  assert.equal(savedSigned.status, 200)
  assert.equal(t.parked.length, 1, 'the decision dispatched through the saved connection')
})

test('registry: a signature-rejected callback still records Last callback with the reason (#223)', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  fc.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata() } }
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_bad', type: 'decided', cbAuthToken: body.cbAuthToken }, { secret: 'whsec_wrong' }),
  )
  assert.equal(res.status, 401)
  assert.equal(t.parked.length, 0)
  const row = statusRowOf(t)
  assert.ok(row.lastCallbackAt, 'a rejected callback must still prove HITLy reached us')
  assert.match(String(row.lastError), /callback rejected: invalid_signature/)
})

test('registry: anonymous resume probes are rejected without touching callback telemetry (#223)', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  await openPlanApproval(t)
  const fc = t.factoryClient()!
  const body = fc.created[0]!.body as Record<string, unknown>
  const res = await t.resumeRoute().handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_anon', type: 'decided', cbAuthToken: body.cbAuthToken }, { bearer: null }),
  )
  assert.equal(res.status, 401)
  const row = statusRowOf(t)
  assert.equal(row.lastCallbackAt ?? null, null, 'anonymous probes must not spam the settings store')
  assert.equal(row.lastError ?? null, null)
})

test('registry: bare resume without usable body metadata keeps the legacy env-config wiring', async () => {
  const t = makeRegistryPlugin({ envFallback: 'all' })
  await openPlanApproval(t) // env-fallback factory, no saved connection
  assert.equal(t.envClient()?.created.length, 1, 'the ask went out through the env-fallback connection')
  const body = t.envClient()!.created[0]!.body as Record<string, unknown>
  // conn-less (legacy) resume reads authority through the plugin-level client.
  t.globalClient.approvals = { apv_1: { id: 'apv_1', status: 'decided', decision: 'accept', metadata: planAuthorityMetadata('fproj_1') } }
  const bare = t.plugin.routes!({} as never).find((r) => r.path === RESUME_PATH)!
  // No factory id in the URL and none in the body: pre-#223 wiring is kept
  // for hosts that never adopted the per-factory URL.
  const res = await bare.handler(
    resumeRequest({ id: 'apv_1', event_id: 'evt_legacy', type: 'decided', cbAuthToken: body.cbAuthToken }, { secret: baseEnv.HITLY_WEBHOOK_SIGNING_SECRETS, factoryProjectId: null }),
  )
  assert.equal(res.status, 200)
  assert.equal(t.parked.length, 1)
})

// ─── Registry mode: per-connection reconciliation (#211 Phase 4) ─────────────

const TWO_BASE_URL = 'https://hitly.two.example'
const TWO_API_KEY = 'htl_two'
const TWO_PROJECT_ID = 'prj_two'
const TWO_SECRET = 'whsec_two'

function seedRow(id: string, status: string, decision: string | null, factoryProjectId: string): FakeApproval {
  return {
    id,
    status,
    decision,
    metadata: {
      [METADATA_KEYS.gate]: 'plan',
      [METADATA_KEYS.sessionId]: `sess_${factoryProjectId}`,
      [METADATA_KEYS.toolCallId]: 'tc-1',
      [METADATA_KEYS.projectId]: factoryProjectId,
    },
  }
}

function twoProjects() {
  return [
    { id: 'fproj_1', orgId: 'org_1', name: 'Primary' },
    { id: 'fproj_2', orgId: 'org_2', name: 'Second' },
  ]
}

async function connectSecond(t: ReturnType<typeof makeRegistryPlugin>) {
  await t.registry.save('org_2', 'user_2', 'fproj_2', {
    hitlyBaseUrl: TWO_BASE_URL,
    hitlyApiKey: TWO_API_KEY,
    projectId: TWO_PROJECT_ID,
    webhookSigningSecret: TWO_SECRET,
  })
  return factoryClientOf(t, 'org_2', 'fproj_2')
}

// The registry creates clients lazily; resolve the connection first so the
// fake client exists before a test seeds its state.
async function factoryClientOf(t: ReturnType<typeof makeRegistryPlugin>, orgId = 'org_1', fpid = 'fproj_1') {
  const conn = await t.registry.resolve(orgId, fpid)
  if (!conn) throw new Error(`no connection for ${fpid}`)
  return t.registry.clientFor(conn) as ReturnType<typeof fakeClient>
}

test('registry: reconcile converges each connected factory through ITS OWN HITLy project', async () => {
  const t = makeRegistryPlugin({ projects: twoProjects() })
  await t.connect()
  const fc2 = await connectSecond(t)
  const fc1 = await factoryClientOf(t)
  fc1.pending = [seedRow('apv_a', 'failed_resume', 'accept', 'fproj_1')]
  fc1.approvals = { apv_a: seedRow('apv_a', 'failed_resume', 'accept', 'fproj_1') }
  fc2.pending = [seedRow('apv_b', 'pending', null, 'fproj_2')]
  fc2.approvals = { apv_b: seedRow('apv_b', 'decided', 'reject', 'fproj_2') }
  const tick = await t.plugin.reconcileNow()
  assert.equal(tick.checked, 2)
  assert.equal(tick.applied, 2)
  assert.equal(t.globalClient.created.length, 0, 'global client must stay unused in registry mode')
  // The failed_resume row gets a settle ack on its OWN project; the plain
  // decided row does not.
  assert.deepEqual(fc1.acked, ['apv_a'])
  assert.deepEqual(fc2.acked, [])
  const bySession = new Map(t.parked.map((p) => [p.sessionId, p.decision]))
  assert.equal(bySession.get('sess_fproj_1'), 'approve')
  assert.equal(bySession.get('sess_fproj_2'), 'decline')
})

test('registry: HITLy gate config wins per connection; outages keep last-known gates (fail-closed)', async () => {
  const t = makeRegistryPlugin()
  await t.connect()
  const fc = await factoryClientOf(t)
  fc.remoteConfig = { gates: { plan: false, review: true, ask_user: true }, mergeAfterAccept: true }
  const tick = await t.plugin.reconcileNow()
  assert.equal(tick.configRefreshed, true)
  type Row = { gates: Record<Gate, boolean>; mergeAfterAccept: boolean }
  const row = () => t.settingsRows.get('org_1|factory:fproj_1') as Row
  assert.equal(row().gates.plan, false)
  assert.equal(row().mergeAfterAccept, true)
  // The factory now honors its own (HITLy-authoritative) gate toggles.
  await openPlanApproval(t)
  assert.equal(fc.created.length, 0, 'plan gate closed by HITLy config must open nothing')
  // Unreachable HITLy: keep last-known gates, never silently re-open them.
  fc.unreachable = true
  const down = await t.plugin.reconcileNow()
  assert.equal(down.configRefreshed, false)
  assert.equal(row().gates.plan, false)
})

test('registry: one unreachable HITLy records its error and does not block other factories', async () => {
  const t = makeRegistryPlugin({ projects: twoProjects() })
  await t.connect()
  const fc2 = await connectSecond(t)
  const fc1 = await factoryClientOf(t)
  fc1.unreachable = true
  fc2.pending = [seedRow('apv_b', 'pending', null, 'fproj_2')]
  fc2.approvals = { apv_b: seedRow('apv_b', 'decided', 'accept', 'fproj_2') }
  const tick = await t.plugin.reconcileNow()
  assert.equal(tick.applied, 1, 'the healthy factory still converges')
  assert.ok(tick.errors >= 1)
  type Row = { lastError?: string | null }
  const row1 = t.settingsRows.get('org_1|factory:fproj_1') as Row
  assert.ok(row1.lastError && /unreachable/.test(row1.lastError), 'failed factory records its status')
})

test('registry: settings routes mount only when a registry is wired', () => {
  const t = makeRegistryPlugin()
  const auth = {
    enabled: () => true,
    ensureUser: async () => undefined,
    tenant: () => ({ orgId: 'org_1', userId: 'user_1' }),
    isOrganizationAdmin: async () => true,
  }
  const routes = t.plugin.routes!({ auth, storage: { projects: { listAll: async () => [] } } } as never)
  for (const path of [
    '/web/integrations/hitly/settings',
    '/web/integrations/hitly/settings/api',
    '/web/integrations/hitly/settings/connect',
    '/web/integrations/hitly/settings/disconnect',
    '/web/integrations/hitly/settings/test',
  ]) {
    assert.ok(routes.some((r) => r.path === path), `settings route ${path}`)
  }
  const legacy = makePlugin().plugin.routes!({} as never)
  assert.ok(!legacy.some((r) => r.path.startsWith('/web/integrations/hitly/settings')))
})

// ---------------------------------------------------------------------------
// Factory-side resolution of a mirrored gate (#212).
//
// The mirrored HITLy item must not stay pending once somebody answers the
// gate on a Factory surface: the second observer pass (the tool's resumed
// completion) closes it as decided-elsewhere, and a late HITLy decision on
// that gate is reported as a conflict instead of silently reaching the agent.
// ---------------------------------------------------------------------------

interface RichClientOptions {
  /** Status HITLy reports when the plugin tries to cancel a decided item. */
  cancelStatus?: number
  /** Authority returned by getApproval (what HITLy actually holds). */
  authority?: { status: string; decision: string | null; metadata?: Record<string, string> }
  cancelThrows?: Error
}

function richClient(options: RichClientOptions = {}) {
  const created: Array<{ body: Record<string, unknown>; key: string }> = []
  const cancels: Array<{ approvalId: string; reason?: string }> = []
  const notes: Array<{ approvalId: string; note: string }> = []
  let approvalId = 'apv_1'
  const client = {
    created,
    cancels,
    notes,
    get approvalId() {
      return approvalId
    },
    createApproval: async (body: Record<string, unknown>, key: string) => {
      created.push({ body, key })
      approvalId = `apv_${created.length}`
      return { id: approvalId, status: 'pending' }
    },
    cancelApproval: async (id: string, reason?: string) => {
      if (options.cancelThrows) throw options.cancelThrows
      if (options.cancelStatus && options.cancelStatus !== 200) {
        throw Object.assign(new Error('Approval is not awaiting a decision'), { status: options.cancelStatus })
      }
      cancels.push({ approvalId: id, reason })
    },
    getApproval: async (id: string) => ({
      id,
      status: options.authority?.status ?? 'pending',
      decision: options.authority?.decision ?? null,
      metadata: options.authority?.metadata ?? {},
    }),
    annotateApproval: async (id: string, note: string) => {
      notes.push({ approvalId: id, note })
      return { recorded: true }
    },
  }
  return client
}

function planResumeOutput(action: 'approved' | 'rejected') {
  return {
    toolId: 'submit_plan',
    content: action === 'approved' ? 'Plan approved by the user.' : 'Plan rejected by the user.',
    isError: false,
    submittedPlan: { title: 'Do the thing', path: '.artifacts/plans/x.md', plan: 'steps', action },
  }
}

function harness(options: { client?: ReturnType<typeof richClient>; gateStore?: GateStateStore; applySeams?: HitlyPluginOptions['applySeams'] } = {}) {
  const client = options.client ?? richClient()
  const gateStore = options.gateStore ?? createMemoryGateStateStore()
  const plugin = new HitlyMastraFactoryPlugin({
    config: parseRuntimeConfig(baseEnv),
    client: client as unknown as HitlyPluginOptions['client'],
    seams: fakeSeams,
    gateStore,
    applySeams: options.applySeams ?? { answerParked: async () => {}, signalSession: async () => {} },
  })
  return { plugin, client, gateStore }
}

test('Factory-side plan approval closes the mirrored HITLy item as decided-elsewhere', async () => {
  const { plugin, client, gateStore } = harness()
  const suspend = toolEvent('submit_plan', { plan: 'do the thing' })
  await plugin.postToolObserver(suspend.args as never)
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 1, 'suspend pass mirrors the parked call')
  assert.equal(plugin.diagnostics().openApprovals, 1)

  const resume = toolEvent('submit_plan', { plan: 'do the thing' }, { output: planResumeOutput('approved') })
  await plugin.postToolObserver(resume.args as never)
  await plugin.drainObserverQueue()

  assert.equal(client.cancels.length, 1, 'the HITLy item is cancelled, not left pending')
  assert.equal(client.cancels[0]!.approvalId, 'apv_1')
  assert.match(String(client.cancels[0]!.reason), /Decided in Mastra Factory: approved/)
  const record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.equal(record!.status, 'factory_resolved')
  assert.equal(record!.factoryDecision, 'approved')
  assert.equal(record!.factoryChannel, 'unknown')
  assert.ok(record!.cancelledAt, 'the cancel is recorded so it is not retried')
  assert.equal(plugin.diagnostics().openApprovals, 0, 'the reconciler stops tracking a closed gate')
})

test('a Factory-side plan rejection cancels too and names the decision in the reason', async () => {
  const { plugin, client } = harness()
  await plugin.postToolObserver(toolEvent('submit_plan', { plan: 'x' }).args as never)
  await plugin.drainObserverQueue()
  await plugin.postToolObserver(
    toolEvent('submit_plan', { plan: 'x' }, { output: planResumeOutput('rejected') }).args as never,
  )
  await plugin.drainObserverQueue()
  assert.equal(client.cancels.length, 1)
  assert.match(String(client.cancels[0]!.reason), /Decided in Mastra Factory: rejected/)
})

test('a late HITLy decision on a Factory-decided gate is a conflict and never reaches the agent', async () => {
  const parked: unknown[] = []
  const { plugin, gateStore } = harness({
    applySeams: { answerParked: async (args) => void parked.push(args), signalSession: async () => {} },
  })
  await plugin.postToolObserver(toolEvent('submit_plan', { plan: 'x' }).args as never)
  await plugin.drainObserverQueue()
  await plugin.postToolObserver(
    toolEvent('submit_plan', { plan: 'x' }, { output: planResumeOutput('approved') }).args as never,
  )
  await plugin.drainObserverQueue()

  const outcome = await applyDecision(
    { id: 'apv_1', status: 'decided', decision: 'accept', gate: 'plan', sessionId: 'sess-1', toolCallId: 'tc-1', metadata: {} },
    plugin.buildApplyDeps(),
  )
  assert.equal(outcome.applied, false)
  assert.equal(outcome.conflict, true)
  assert.equal(parked.length, 0, 'the agent is never told the plan was approved from HITLy')
  const record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.equal(record!.status, 'conflict', 'the clash is recorded on the gate')
  assert.equal(record!.conflict!.factoryDecision, 'approved')
  assert.equal(record!.conflict!.hitlyDecision, 'accept')
})

test('a HITLy decision applied first is not mistaken for a Factory decision', async () => {
  const parked: unknown[] = []
  const { plugin, client, gateStore } = harness({
    applySeams: { answerParked: async (args) => void parked.push(args), signalSession: async () => {} },
  })
  await plugin.postToolObserver(toolEvent('submit_plan', { plan: 'x' }).args as never)
  await plugin.drainObserverQueue()

  // HITLy decides first: the decision is applied, the parked call answers, and
  // the tool then completes — the resumed pass must not cancel anything.
  const outcome = await applyDecision(
    { id: 'apv_1', status: 'decided', decision: 'accept', gate: 'plan', sessionId: 'sess-1', toolCallId: 'tc-1', metadata: {} },
    plugin.buildApplyDeps(),
  )
  assert.equal(outcome.applied, true)
  assert.equal(parked.length, 1)

  await plugin.postToolObserver(
    toolEvent('submit_plan', { plan: 'x' }, { output: planResumeOutput('approved') }).args as never,
  )
  await plugin.drainObserverQueue()
  assert.equal(client.cancels.length, 0, 'our own approve is not a decision made elsewhere')
  const record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.equal(record!.status, 'hitly_applied')
})

test('a gate answered in Factory before it was ever mirrored stays remembered', async () => {
  const { plugin, client, gateStore } = harness()
  await plugin.postToolObserver(
    toolEvent('submit_plan', { plan: 'x' }, { output: planResumeOutput('approved') }).args as never,
  )
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 0, 'nothing is mirrored for an already-answered call')
  const record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.equal(record!.status, 'factory_resolved')

  // A late HITLy decision on the same call is still refused, even though no
  // HITLy item was ever created by this process.
  const parked: unknown[] = []
  const outcome = await applyDecision(
    { id: 'apv_1', status: 'decided', decision: 'accept', gate: 'plan', sessionId: 'sess-1', toolCallId: 'tc-1', metadata: {} },
    plugin.buildApplyDeps(),
  )
  assert.equal(outcome.applied, false)
  assert.equal(outcome.conflict, true)
  assert.equal(parked.length, 0)
  void gateStore
})

test('mid-air: HITLy decided first, so the cancel 409s and the clash is reported, not swallowed', async () => {
  const { plugin, client, gateStore } = harness({
    client: richClient({ cancelStatus: 409, authority: { status: 'decided', decision: 'accept' } }),
  })
  await plugin.postToolObserver(toolEvent('submit_plan', { plan: 'x' }).args as never)
  await plugin.drainObserverQueue()
  await plugin.postToolObserver(
    toolEvent('submit_plan', { plan: 'x' }, { output: planResumeOutput('rejected') }).args as never,
  )
  await plugin.drainObserverQueue()

  assert.equal(client.cancels.length, 0, 'the cancel was rejected by HITLy')
  assert.equal(client.notes.length, 1, 'the conflict is annotated on the HITLy item')
  assert.match(client.notes[0]!.note, /HITLy/)
  const record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.equal(record!.status, 'conflict')
  assert.equal(record!.conflict!.hitlyDecision, 'accept')
  assert.equal(record!.conflict!.factoryDecision, 'rejected')
  assert.equal(plugin.diagnostics().openApprovals, 0)
})

test('a Factory-answered ask_user closes the mirrored question', async () => {
  const { plugin, client } = harness()
  await plugin.postToolObserver(toolEvent('ask_user', { question: 'Which API version?' }).args as never)
  await plugin.drainObserverQueue()
  await plugin.postToolObserver(
    toolEvent('ask_user', { question: 'Which API version?' }, { output: { content: 'User answered: v2', isError: false } }).args as never,
  )
  await plugin.drainObserverQueue()
  assert.equal(client.cancels.length, 1)
  assert.match(String(client.cancels[0]!.reason), /Decided in Mastra Factory: answered/)
})

test('the suspend and resume passes may arrive concurrently: the call is mirrored once and closed once', async () => {
  const { plugin, client, gateStore } = harness()
  const suspend = toolEvent('submit_plan', { plan: 'x' })
  const resume = toolEvent('submit_plan', { plan: 'x' }, { output: planResumeOutput('approved') })
  // Not awaited in sequence: the resume pass must queue behind the suspend pass
  // rather than racing it and concluding there is nothing open to close.
  await Promise.all([plugin.postToolObserver(suspend.args as never), plugin.postToolObserver(resume.args as never)])
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 1)
  assert.equal(client.cancels.length, 1)
  const record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.equal(record!.status, 'factory_resolved')
})

test('the host can name the surface that decided, for the audit trail', async () => {
  const client = richClient()
  const gateStore = createMemoryGateStateStore()
  const plugin = new HitlyMastraFactoryPlugin({
    config: parseRuntimeConfig(baseEnv),
    client: client as unknown as HitlyPluginOptions['client'],
    seams: fakeSeams,
    gateStore,
    applySeams: { answerParked: async () => {}, signalSession: async () => {} },
    resolveFactoryDecisionChannel: () => 'ui',
  })
  await plugin.postToolObserver(toolEvent('submit_plan', { plan: 'x' }).args as never)
  await plugin.drainObserverQueue()
  await plugin.postToolObserver(
    toolEvent('submit_plan', { plan: 'x' }, { output: planResumeOutput('approved') }).args as never,
  )
  await plugin.drainObserverQueue()
  const record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.equal(record!.factoryChannel, 'ui')
  assert.match(String(client.cancels[0]!.reason), /channel: ui/)
})

test('a cancel that keeps failing is retried by the reconciler instead of being forgotten', async () => {
  let attempts = 0
  const client = richClient()
  client.cancelApproval = async () => {
    attempts += 1
    if (attempts === 1) throw new Error('ECONNRESET')
  }
  const { plugin, gateStore } = harness({ client })
  await plugin.postToolObserver(toolEvent('submit_plan', { plan: 'x' }).args as never)
  await plugin.drainObserverQueue()
  await plugin.postToolObserver(
    toolEvent('submit_plan', { plan: 'x' }, { output: planResumeOutput('approved') }).args as never,
  )
  await plugin.drainObserverQueue()
  let record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.equal(record!.status, 'factory_resolved')
  assert.equal(record!.cancelledAt, undefined, 'still open: the cancel never landed')
  assert.equal(plugin.diagnostics().openApprovals, 1, 'the reconciler keeps it in the open set')

  await plugin.reconcileNow()
  record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.ok(record!.cancelledAt, 'the second attempt landed')
  assert.equal(plugin.diagnostics().openApprovals, 0)
})

test('a later observer pass retries a cancel that previously failed', async () => {
  let attempts = 0
  const client = richClient()
  client.cancelApproval = async () => {
    attempts += 1
    if (attempts === 1) throw new Error('ECONNRESET')
  }
  const { plugin, gateStore } = harness({ client })
  await plugin.postToolObserver(toolEvent('submit_plan', { plan: 'x' }).args as never)
  await plugin.drainObserverQueue()
  const resume = toolEvent('submit_plan', { plan: 'x' }, { output: planResumeOutput('approved') })
  await plugin.postToolObserver(resume.args as never)
  await plugin.drainObserverQueue()
  let record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.equal(record!.cancelledAt, undefined, 'the first cancel attempt failed')

  // The same tool call observed again (a further pass) closes it without
  // waiting for the reconciliation poll.
  await plugin.postToolObserver(resume.args as never)
  await plugin.drainObserverQueue()
  record = await gateStore.load(gateStateKey('sess-1', 'tc-1', 'plan'))
  assert.ok(record!.cancelledAt, 'the retry landed')
  assert.equal(attempts, 2, 'one failed attempt, one successful retry')
})

test('a review verdict is mirrored but has no Factory-side resolution to detect', async () => {  const { plugin, client } = harness()
  await plugin.postToolObserver(
    toolEvent('factory_record_review_verdict', { verdict: 'approve' }, { output: { prUrl: 'https://github.com/hitly-net/hitly/pull/9' } }).args as never,
  )
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 1)
  await plugin.postToolObserver(
    toolEvent('factory_record_review_verdict', { verdict: 'approve' }, { output: { content: 'Verdict recorded.' } }).args as never,
  )
  await plugin.drainObserverQueue()
  assert.equal(client.cancels.length, 0, 'a recorded verdict is not somebody answering the gate')
})

// --- #225: tool-call identity when the host supplies no toolCallId ---------

function noIdEvent(toolName: string, input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return toolEvent(toolName, input, { toolCallId: undefined, ...extra })
}

test('#225 two distinct plan suspends without a host tool-call id create two HITLy items', async () => {
  const { plugin, client } = harness()
  await plugin.postToolObserver(noIdEvent('submit_plan', { plan: 'first' }).args as never)
  await plugin.drainObserverQueue()
  await plugin.postToolObserver(noIdEvent('submit_plan', { plan: 'second' }).args as never)
  await plugin.drainObserverQueue()

  assert.equal(client.created.length, 2, 'one item per suspend, not one per session')
  const keys = client.created.map((c) => c.key)
  assert.equal(new Set(keys).size, 2, 'create-once keys must differ')
  for (const key of keys) {
    assert.doesNotMatch(key, /:unknown/, 'the literal `unknown` fallback is gone')
    assert.match(key, /hitly-synth:/, 'minted ids are namespaced as synthetic')
  }
  const ids = client.created.map((c) => (c.body.metadata as Record<string, string>)['net.hitly/factory/tool-call-id'])
  assert.equal(new Set(ids).size, 2)
  assert.equal(plugin.diagnostics().openApprovals, 2)
})

test('#225 the same suspend observed twice without a host id still creates ONE item', async () => {
  const { plugin, client } = harness()
  const suspend = noIdEvent('submit_plan', { plan: 'x' })
  // No drain between the two posts: both passes are queued while the first is
  // still in flight, so an unstable mint would double-create here.
  await plugin.postToolObserver(suspend.args as never)
  await plugin.postToolObserver(suspend.args as never)
  await plugin.drainObserverQueue()
  await plugin.postToolObserver(suspend.args as never)
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 1)
})

test('#225 declining a plan in Factory and re-requesting the identical plan opens a NEW item', async () => {
  const { plugin, client } = harness()
  const suspend = noIdEvent('submit_plan', { plan: 'same steps' })
  await plugin.postToolObserver(suspend.args as never)
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 1)

  // Decided on the Factory side: the resume pass carries the rejection.
  await plugin.postToolObserver(
    noIdEvent('submit_plan', { plan: 'same steps' }, { output: planResumeOutput('rejected') }).args as never,
  )
  await plugin.drainObserverQueue()
  assert.equal(client.cancels.length, 1, 'the declined item is closed')

  // The agent re-requests approval with a byte-identical plan: new suspend,
  // new identity — not a create-once replay of the declined item.
  await plugin.postToolObserver(suspend.args as never)
  await plugin.drainObserverQueue()
  assert.equal(client.created.length, 2, 'the re-request is its own HITLy item')
  assert.notEqual(client.created[0]!.key, client.created[1]!.key)
})

test('#225 a host tool-call id nested in the execute context is used verbatim', async () => {
  const { plugin, client, gateStore } = harness()
  const context = { get: (_k: string) => undefined, agent: { toolCallId: 'tc-nested-1' } }
  await plugin.postToolObserver(noIdEvent('submit_plan', { plan: 'p' }, { context }).args as never)
  await plugin.drainObserverQueue()

  assert.equal(client.created.length, 1)
  const { body, key } = client.created[0]!
  assert.equal((body.metadata as Record<string, string>)['net.hitly/factory/tool-call-id'], 'tc-nested-1')
  assert.equal(key, 'hitly-mf:sess-1:tc-nested-1', 'no mint when the host gave a real id')
  const record = await gateStore.load(gateStateKey('sess-1', 'tc-nested-1', 'plan'))
  assert.ok(record, 'durable record is keyed by the real id')
})
