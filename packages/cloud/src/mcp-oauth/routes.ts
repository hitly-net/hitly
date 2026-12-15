import { NextResponse } from 'next/server'

/**
 * Open-source stub. Delegated MCP OAuth (marketplace agents such as Grok)
 * is a hosted-edition capability: it requires the cloud authorization
 * server and the token-validation seam on the host API.
 */

export type AuthorizeContext = {
  userId: string
  projects: Array<{
    workspaceId: string
    workspaceName: string
    projectId: string
    projectName: string
    plugin: string
  }>
  createTarget: {
    workspaceId: string
    workspaceName: string
    liveProjectLimitReached: boolean
  } | null
}

export type CreateHttpProjectResult =
  | { ok: true; projectId: string; projectName: string; workspaceId: string; workspaceName: string }
  | { ok: false; reason: 'limit_reached'; message: string }
  | { ok: false; reason: 'forbidden' | 'validation' | 'unavailable'; message: string }

export type CreateHttpProjectFn = (args: {
  userId: string
  workspaceId: string
  name: string
  idempotencyKey: string
}) => Promise<CreateHttpProjectResult>

export type AuthorizeHooks = {
  createHttpProject?: CreateHttpProjectFn
}

function mcpOAuthUnavailable(): Response {
  return NextResponse.json(
    { error: 'MCP OAuth is not available in the open-source edition' },
    { status: 404 },
  )
}

export function handleAuthorizationServerMetadata(): Response {
  return mcpOAuthUnavailable()
}

export async function handleAuthorize(
  _request: Request,
  _ctx: AuthorizeContext | null,
  _hooks?: AuthorizeHooks,
): Promise<Response> {
  return mcpOAuthUnavailable()
}

export async function submitConsent(
  _request: Request,
  _ctx: AuthorizeContext | null,
  _hooks?: AuthorizeHooks,
): Promise<Response> {
  return mcpOAuthUnavailable()
}

export async function handleTokenEndpoint(_request: Request): Promise<Response> {
  return mcpOAuthUnavailable()
}

export async function handleRegisterEndpoint(_request: Request): Promise<Response> {
  return mcpOAuthUnavailable()
}

export async function handleRevokeEndpoint(_request: Request): Promise<Response> {
  return mcpOAuthUnavailable()
}

export async function handleVerifyToken(_request: Request): Promise<Response> {
  return mcpOAuthUnavailable()
}

export async function handleRevokeAll(_workspaceId: string): Promise<{ revoked: number }> {
  return { revoked: 0 }
}

export async function listConnections(
  _workspaceId: string,
): Promise<Array<{ clientName: string; projectName: string; createdAt: string | null; lastUsedAt: string | null }>> {
  return []
}
