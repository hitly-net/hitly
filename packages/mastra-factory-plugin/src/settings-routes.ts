/**
 * Interim per-factory HITLy connection settings (hitly-net/hitly#211).
 *
 * Until upstream ships a Connections extension point, the plugin serves its
 * own admin surface under `/web/integrations/hitly/settings`: a
 * server-rendered page plus a small JSON API. Every route is gated
 * ensureUser → tenant → organization-admin, and NO response ever contains a
 * stored secret — API keys appear masked, webhook signing secrets are only
 * ever reported as configured-or-not.
 *
 * Like index.ts, this module MUST NOT import @mastra/*: it is loaded inside
 * the HITLy app process too. The host context arrives as `unknown` and is
 * narrowed structurally, mirroring the resume route's `rawRequestFrom`.
 */

import { HitlyConnectionRegistry, type FactoryProjectLister, type ResolvedConnection, type SaveConnectionInput } from './connections.ts'
import { HitlyClient } from './hitly-client.ts'
import { collectConnectionCards } from './connection-cards.ts'
import { renderConnectionsBootScript, anchorSelectorsWithEnv } from './connections-boot.ts'
import { isFactoryUiPatchEnabled } from './patch-factory-ui.ts'
import { renderSettingsDocument, renderSettingsFragment, settingsConnectionView, type SettingsRenderOptions } from './settings-ui.ts'
import { renderSettingsAppScript } from './settings-app.ts'

export const SETTINGS_BASE_PATH = '/web/integrations/hitly/settings'

/** Structural mirror of @mastra/factory's RouteAuth (kept @mastra-free). */
export interface SettingsRouteAuth {
  enabled(): boolean
  ensureUser(c: unknown): Promise<unknown>
  tenant(c: unknown): { orgId?: string; userId?: string } | undefined
  isOrganizationAdmin(c: unknown, organizationId: string): Promise<boolean>
}

export interface ConnectionTestResult {
  ok: boolean
  error?: string
  /**
   * Saved-connection tests only: caveats the read-only probe cannot detect
   * (#223), plus the callback telemetry the Settings UI needs to show whether
   * HITLy has actually reached this connection.
   */
  warnings?: string[]
  lastCallbackAt?: string | null
  lastError?: string | null
}

export interface SettingsRoutesDeps {
  registry: HitlyConnectionRegistry
  /** Host auth (IntegrationContext.auth). Routes fail closed when absent. */
  auth?: SettingsRouteAuth
  /** Host project lister (IntegrationContext.storage.projects) for the connect form. */
  projects?: FactoryProjectLister
  /** Overridable so tests can prove the probe is read-only. */
  connectionTester?: (input: SaveConnectionInput) => Promise<ConnectionTestResult>
  /** Per-card status timeout for the Connections card API. */
  cardTimeoutMs?: number
  fetchImpl?: typeof fetch
  log?(level: string, message: string, context?: Record<string, unknown>): void
}

export interface SettingsApiRoute {
  path: string
  method: 'GET' | 'POST'
  requiresAuth: boolean
  handler: (context: unknown) => Promise<Response>
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function requestFrom(context: unknown): Request {
  if (context instanceof Request) return context
  const candidate = context as { req?: { raw?: unknown } } | null
  if (candidate?.req?.raw instanceof Request) return candidate.req.raw
  throw new TypeError('hitly settings: expected a Request or Hono context')
}

function maskSecret(value: string): string {
  if (!value) return ''
  return `••••${value.slice(-4)}`
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function html(body: string): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
}

interface Authorized {
  orgId: string
  userId: string
}

async function authorize(deps: SettingsRoutesDeps, c: unknown): Promise<Authorized | Response> {
  const auth = deps.auth
  if (!auth) return json(503, { error: 'hitly settings: auth unavailable on host context' })
  try {
    await auth.ensureUser(c)
  } catch {
    return json(401, { error: 'authentication required' })
  }
  const tenant = auth.tenant(c)
  if (!auth.enabled()) {
    // Local single-user development mode: everyone present is an admin.
    return { orgId: tenant?.orgId ?? 'default', userId: tenant?.userId ?? 'local' }
  }
  const orgId = tenant?.orgId
  if (!orgId) return json(401, { error: 'authentication required' })
  let admin = false
  try {
    admin = await auth.isOrganizationAdmin(c, orgId)
  } catch {
    admin = false // fail closed
  }
  if (!admin) return json(403, { error: 'organization admin required' })
  return { orgId, userId: tenant?.userId ?? 'unknown' }
}

/** Secret-free projection of a connection for the settings UI/JSON. */
function connectionView(conn: ResolvedConnection) {
  return {
    factoryProjectId: conn.factoryProjectId,
    factoryName: conn.factoryName ?? null,
    orgId: conn.orgId,
    source: conn.source,
    hitlyBaseUrl: conn.status.hitlyBaseUrl,
    hitlyProjectId: conn.status.projectId,
    apiKeyMasked: maskSecret(conn.status.hitlyApiKey),
    signingSecretsConfigured: conn.status.webhookSigningSecrets.length,
    gates: conn.config.gates,
    mergeAfterAccept: conn.status.mergeAfterAccept,
    connectedAt: conn.status.connectedAt,
    lastCallbackAt: conn.status.lastCallbackAt ?? null,
    lastError: conn.status.lastError ?? null,
  }
}

type ConnectionView = ReturnType<typeof connectionView>

async function readJsonBody(context: unknown): Promise<Record<string, unknown>> {
  const body = await requestFrom(context).json()
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('expected a JSON object')
  return body as Record<string, unknown>
}

function requiredString(body: Record<string, unknown>, field: string): string {
  const value = body[field]
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} is required`)
  return value.trim()
}

const defaultConnectionTester =
  (deps: SettingsRoutesDeps) =>
  async (input: SaveConnectionInput): Promise<ConnectionTestResult> => {
    // Read-only probe: GET the HITLy integration config endpoint. Never POSTs,
    // never creates an approval, never touches gates.
    const client = new HitlyClient({
      hitlyBaseUrl: input.hitlyBaseUrl,
      hitlyApiKey: input.hitlyApiKey,
      projectId: input.projectId,
      fetchImpl: deps.fetchImpl,
    })
    try {
      await client.getIntegrationConfig()
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

/**
 * What a saved-connection Test can say beyond the read-only probe (#223):
 * the probe authenticates with the API key only, so it can NEVER prove the
 * STORED webhook signing secret matches what HITLy signs callbacks with —
 * a wrong secret still tests "connected" today. Until the HITLy server ships
 * a signing-verification token (follow-up issue), report the callback
 * telemetry instead: lastCallbackAt === null or a callback lastError is the
 * operator's warning that the secret was never validated against a real
 * signature.
 */
function callbackStatusView(conn: ResolvedConnection): Pick<ConnectionTestResult, 'warnings' | 'lastCallbackAt' | 'lastError'> {
  const warnings: string[] = []
  if (conn.source === 'env') {
    warnings.push('this factory is served by deployment env fallback credentials, not a saved Settings connection')
  }
  const lastCallbackAt = conn.status.lastCallbackAt ?? null
  const lastError = conn.status.lastError ?? null
  if (lastError) warnings.push(`last callback/worker error: ${lastError}`)
  else if (lastCallbackAt === null) {
    warnings.push(
      'HITLy has never delivered a callback to this connection; Test cannot verify the signing secret until one arrives — confirm it is the HITLy project webhook signing secret (whsec_…), not the resume secret',
    )
  }
  return { warnings, lastCallbackAt, lastError }
}

// ---------------------------------------------------------------------------
// rendering inputs
// ---------------------------------------------------------------------------

/**
 * `?factoryProjectId=` from a settings URL. The Connections card deep-links with it so
 * the sheet opens with the right factory preselected.
 */
function queryFactoryProjectId(context: unknown): string | undefined {
  try {
    const param = new URL(requestFrom(context).url, 'http://localhost').searchParams.get('factoryProjectId')
    return param && param.trim() ? param.trim() : undefined
  } catch {
    return undefined
  }
}

/** The renderer options for one org, from the route's own data pulls. */
function renderOptions(
  conns: ResolvedConnection[],
  orgProjects: Array<{ id: string; name?: string }>,
  selectedFactoryProjectId?: string,
): SettingsRenderOptions {
  return {
    connections: conns.map(settingsConnectionView),
    orgProjects,
    envFallbackActive: conns.some((conn) => conn.source === 'env'),
    selectedFactoryProjectId,
    basePath: SETTINGS_BASE_PATH,
  }
}

function staticAsset(body: string, contentType: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': contentType,
      // The Factory UI patch is removable at runtime, so stale assets must not linger.
      'cache-control': 'no-store',
    },
  })
}

// ---------------------------------------------------------------------------
// route factory
// ---------------------------------------------------------------------------

export function buildSettingsRoutes(deps: SettingsRoutesDeps): SettingsApiRoute[] {
  const tester = deps.connectionTester ?? defaultConnectionTester(deps)

  const listConnections = async (orgId: string | null): Promise<{ conns: ResolvedConnection[]; orgProjects: Array<{ id: string; name?: string }> }> => {
    const all = await deps.registry.listAll()
    const conns = orgId ? all.filter((conn) => conn.orgId === orgId) : all
    let orgProjects: Array<{ id: string; name?: string }> = []
    if (orgId && deps.projects) {
      try {
        orgProjects = (await deps.projects.listAll())
          .filter((project) => project.orgId === orgId)
          .map((project) => ({ id: project.id, name: project.name }))
      } catch (error) {
        deps.log?.('warn', 'hitly settings: project list failed', { error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { conns, orgProjects }
  }

  return [
    {
      path: SETTINGS_BASE_PATH,
      method: 'GET',
      requiresAuth: false, // gated manually below — the host has no idea what this page is
      handler: async (context) => {
        const authed = await authorize(deps, context)
        if (authed instanceof Response) return authed
        const { conns, orgProjects } = await listConnections(authed.orgId)
        return html(renderSettingsDocument(renderOptions(conns, orgProjects, queryFactoryProjectId(context))))
      },
    },
    {
      // The same surface as injectable sheet content for Settings → Connections. Gated
      // exactly like the page: it carries connection metadata, admin-only.
      path: `${SETTINGS_BASE_PATH}/panel`,
      method: 'GET',
      requiresAuth: false,
      handler: async (context) => {
        const authed = await authorize(deps, context)
        if (authed instanceof Response) return authed
        const { conns, orgProjects } = await listConnections(authed.orgId)
        return html(renderSettingsFragment(renderOptions(conns, orgProjects, queryFactoryProjectId(context))))
      },
    },
    {
      // Client behavior for both surfaces. Public, like boot.js: it is static,
      // secret-free code, and every endpoint it calls is gated above.
      path: `${SETTINGS_BASE_PATH}/settings-app.js`,
      method: 'GET',
      requiresAuth: false,
      handler: async () => staticAsset(renderSettingsAppScript({ basePath: SETTINGS_BASE_PATH }), 'text/javascript; charset=utf-8'),
    },
    {
      path: `${SETTINGS_BASE_PATH}/api`,
      method: 'GET',
      requiresAuth: false,
      handler: async (context) => {
        const authed = await authorize(deps, context)
        if (authed instanceof Response) return authed
        const { conns } = await listConnections(authed.orgId)
        const views: ConnectionView[] = conns.map(connectionView)
        return json(200, { connections: views })
      },
    },
    {
      path: `${SETTINGS_BASE_PATH}/connect`,
      method: 'POST',
      requiresAuth: false,
      handler: async (context) => {
        const authed = await authorize(deps, context)
        if (authed instanceof Response) return authed
        try {
          const body = await readJsonBody(context)
          const factoryProjectId = requiredString(body, 'factoryProjectId')
          const saved = await deps.registry.save(authed.orgId, authed.userId, factoryProjectId, {
            hitlyBaseUrl: requiredString(body, 'hitlyBaseUrl'),
            hitlyApiKey: requiredString(body, 'hitlyApiKey'),
            projectId: requiredString(body, 'projectId'),
            webhookSigningSecret: requiredString(body, 'webhookSigningSecret'),
          })
          const conn = await deps.registry.resolve(authed.orgId, factoryProjectId)
          deps.log?.('info', 'hitly settings: connection saved', { orgId: authed.orgId, factoryProjectId })
          return json(200, { ok: true, connectedAt: saved.connectedAt, connection: conn ? connectionView(conn) : null })
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    {
      path: `${SETTINGS_BASE_PATH}/disconnect`,
      method: 'POST',
      requiresAuth: false,
      handler: async (context) => {
        const authed = await authorize(deps, context)
        if (authed instanceof Response) return authed
        try {
          const body = await readJsonBody(context)
          const factoryProjectId = requiredString(body, 'factoryProjectId')
          await deps.registry.disconnect(authed.orgId, factoryProjectId)
          deps.log?.('info', 'hitly settings: connection disconnected', { orgId: authed.orgId, factoryProjectId })
          return json(200, { ok: true })
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    {
      path: `${SETTINGS_BASE_PATH}/test`,
      method: 'POST',
      requiresAuth: false,
      handler: async (context) => {
        const authed = await authorize(deps, context)
        if (authed instanceof Response) return authed
        try {
          const body = await readJsonBody(context)
          let input: SaveConnectionInput
          let testedSavedConn: ResolvedConnection | null = null
          if (body.hitlyBaseUrl || body.hitlyApiKey || body.projectId) {
            // Test unsaved credentials straight from the form.
            input = {
              hitlyBaseUrl: requiredString(body, 'hitlyBaseUrl'),
              hitlyApiKey: requiredString(body, 'hitlyApiKey'),
              projectId: requiredString(body, 'projectId'),
              webhookSigningSecret: '',
            }
          } else {
            const factoryProjectId = requiredString(body, 'factoryProjectId')
            const conn = await deps.registry.resolve(authed.orgId, factoryProjectId)
            if (!conn) return json(404, { error: 'no connection for this factory' })
            testedSavedConn = conn
            input = {
              hitlyBaseUrl: conn.status.hitlyBaseUrl,
              hitlyApiKey: conn.status.hitlyApiKey,
              projectId: conn.status.projectId,
              webhookSigningSecret: '',
            }
          }
          const result = await tester(input)
          return json(200, testedSavedConn ? { ...result, ...callbackStatusView(testedSavedConn) } : result)
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    {
      // Card data for the version-patched Settings → Connections screen. Same
      // org-admin gate as the settings page: cards are admin-visible only.
      path: `${SETTINGS_BASE_PATH}/cards/api`,
      method: 'GET',
      requiresAuth: false,
      handler: async (context) => {
        const authed = await authorize(deps, context)
        if (authed instanceof Response) return authed
        let factoryProjectId: string | undefined
        try {
          const raw = requestFrom(context).url
          const param = new URL(raw, 'http://localhost').searchParams.get('factoryProjectId')
          factoryProjectId = param && param.trim() ? param.trim() : undefined
        } catch {
          return json(400, { error: 'invalid request url' })
        }
        const cards = await collectConnectionCards(
          { orgId: authed.orgId, userId: authed.userId, factoryProjectId },
          { timeoutMs: deps.cardTimeoutMs, log: deps.log },
        )
        return json(200, { cards })
      },
    },
    {
      // The DOM bootstrap the built SPA loads. Public: it is static, secret-free
      // code, and the cards it fetches are gated by the route above.
      path: `${SETTINGS_BASE_PATH}/cards/boot.js`,
      method: 'GET',
      requiresAuth: false,
      handler: async () => {
        if (!isFactoryUiPatchEnabled()) return json(404, { error: 'hitly Factory UI patch is disabled' })
        return new Response(
          renderConnectionsBootScript({ basePath: SETTINGS_BASE_PATH, anchorSelectors: anchorSelectorsWithEnv() }),
          {
            status: 200,
            headers: {
              'content-type': 'text/javascript; charset=utf-8',
              // The patch is removable at runtime, so a stale script must not linger.
              'cache-control': 'no-store',
            },
          },
        )
      },
    },
  ]
}
