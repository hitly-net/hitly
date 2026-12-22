import { NextResponse } from 'next/server'
import type {
  RegisteredCallbackMutation,
  RegisteredCallbackPublic,
  RegisteredCallbackRemoval,
} from './registered-callbacks'

function succeeded(
  result: RegisteredCallbackMutation,
): result is { ok: true; callback: RegisteredCallbackPublic } {
  return (result as { ok?: unknown }).ok === true
}

function removed(result: RegisteredCallbackRemoval): result is { ok: true } {
  return (result as { ok?: unknown }).ok === true
}

/**
 * Handler core for /api/v1/projects/:id/callbacks (issue #222).
 *
 * Kept separate from the Next route module (pattern:
 * lib/original-request-route.ts) so the admin gate, the write-only secret
 * contract and the status mapping are unit-testable without a session or a
 * database. The route module supplies the real dependencies inside
 * `withApiTenant`, which is what scopes these calls to the tenant workspace.
 *
 * Secret rule: no handler here ever reads `secret` out of storage. Reads go
 * through `RegisteredCallbackPublic`, which has no `secret` field, so leaking
 * a stored secret through this surface is a type error.
 */

export interface CallbacksProjectGuard {
  ok: true
  canAdmin: boolean
}

export interface CallbacksProjectDenied {
  ok: false
  response: NextResponse
}

export type CallbacksProjectCheck = CallbacksProjectGuard | CallbacksProjectDenied

export type CallbacksWriteInput = {
  url: string
  authMode: string
  secret: string
  /** Issue #158 opt-in. Omitted = false (the default). */
  receiveDecisionsWithoutCallbackUrl?: boolean
}
export type CallbacksWritePatch = {
  url?: string
  authMode?: string
  secret?: string
  /** Issue #158 opt-in. Omitted = unchanged. */
  receiveDecisionsWithoutCallbackUrl?: boolean
}

export interface CallbacksRouteDeps {
  /** requireApiProject: resolves visibility (404) and the admin flag. */
  requireProject: (projectId: string) => Promise<CallbacksProjectCheck>
  listCallbacks: (projectId: string) => Promise<RegisteredCallbackPublic[]>
  addCallback: (projectId: string, input: CallbacksWriteInput) => Promise<RegisteredCallbackMutation>
  updateCallback: (
    projectId: string,
    id: string,
    patch: CallbacksWritePatch,
  ) => Promise<RegisteredCallbackMutation>
  removeCallback: (projectId: string, id: string) => Promise<RegisteredCallbackRemoval>
}

function forbidden(): NextResponse {
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
}

/** 404 for "Callback not found", otherwise the lib's declared status or 400. */
function writeFailure(result: { error: string; code?: string; status?: number }): NextResponse {
  const fallback = /not found/i.test(result.error) ? 404 : 400
  const status = typeof result.status === 'number' ? result.status : fallback
  return NextResponse.json(result.code ? { error: result.error, code: result.code } : { error: result.error }, { status })
}

async function guardProject(
  projectId: string,
  deps: CallbacksRouteDeps,
): Promise<NextResponse | { canAdmin: true }> {
  const guard = await deps.requireProject(projectId)
  if (!guard.ok) return guard.response
  if (!guard.canAdmin) return forbidden()
  return { canAdmin: true }
}

export async function handleCallbacksGet(
  projectId: string,
  deps: CallbacksRouteDeps,
): Promise<NextResponse> {
  const guard = await guardProject(projectId, deps)
  if (guard instanceof NextResponse) return guard
  return NextResponse.json({ callbacks: await deps.listCallbacks(projectId) })
}

/** Strict boolean: only `true`/`false` (or their exact string forms) are accepted. */
function readBooleanField(
  body: Record<string, unknown>,
  key: string,
): { value?: boolean } | { error: string } {
  const value = body[key]
  if (value === undefined) return {}
  if (typeof value === 'boolean') return { value }
  if (value === 'true') return { value: true }
  if (value === 'false') return { value: false }
  return { error: `${key} must be a boolean` }
}

export async function handleCallbacksPost(
  body: Record<string, unknown>,
  projectId: string,
  deps: CallbacksRouteDeps,
): Promise<NextResponse> {
  const guard = await guardProject(projectId, deps)
  if (guard instanceof NextResponse) return guard
  const receive = readBooleanField(body, 'receiveDecisionsWithoutCallbackUrl')
  if ('error' in receive) return NextResponse.json({ error: receive.error }, { status: 400 })
  const result = await deps.addCallback(projectId, {
    url: String(body.url ?? ''),
    authMode: String(body.authMode ?? ''),
    secret: String(body.secret ?? ''),
    receiveDecisionsWithoutCallbackUrl: receive.value,
  })
  if (succeeded(result)) return NextResponse.json({ callback: result.callback }, { status: 201 })
  return writeFailure(result)
}

export async function handleCallbacksPatch(
  body: Record<string, unknown>,
  projectId: string,
  deps: CallbacksRouteDeps,
): Promise<NextResponse> {
  const guard = await guardProject(projectId, deps)
  if (guard instanceof NextResponse) return guard
  const id = String(body.id ?? '')
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  const patch: CallbacksWritePatch = {}
  for (const key of ['url', 'authMode', 'secret'] as const) {
    if (body[key] !== undefined) patch[key] = String(body[key])
  }
  const receive = readBooleanField(body, 'receiveDecisionsWithoutCallbackUrl')
  if ('error' in receive) return NextResponse.json({ error: receive.error }, { status: 400 })
  if (receive.value !== undefined) patch.receiveDecisionsWithoutCallbackUrl = receive.value
  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
  }
  const result = await deps.updateCallback(projectId, id, patch)
  if (succeeded(result)) return NextResponse.json({ callback: result.callback })
  return writeFailure(result)
}

export async function handleCallbacksDelete(
  searchParams: URLSearchParams,
  projectId: string,
  deps: CallbacksRouteDeps,
): Promise<NextResponse> {
  const guard = await guardProject(projectId, deps)
  if (guard instanceof NextResponse) return guard
  const id = searchParams.get('id') ?? ''
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
  const result = await deps.removeCallback(projectId, id)
  if (removed(result)) return NextResponse.json({ ok: true })
  return writeFailure(result)
}
