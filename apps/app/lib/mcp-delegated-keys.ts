/**
 * Identity and counting rules for MCP OAuth anchor rows in project_api_keys
 * (hitly-net/hitly#375).
 *
 * Cloud's consent path mints these rows via create_mcp_oauth_key so approvals
 * keep a stable requesterKeyId. They must not consume the plan's api_keys
 * allowance; reconnects replace the prior anchor for the same
 * (client, user, project) instead of stacking.
 */

export const USER_API_KEY_KIND = 'user' as const
export const MCP_DELEGATED_API_KEY_KIND = 'mcp_delegated' as const
export type ProjectApiKeyKindName = typeof USER_API_KEY_KIND | typeof MCP_DELEGATED_API_KEY_KIND

/** Display / stored name used by the Cloud mint path. */
export const MCP_DELEGATED_API_KEY_NAME = 'HITLy MCP (delegated)'

/** Stable id prefix Cloud's anchorKeyId() uses (`key_mcp_` + 24 hex). */
export const MCP_DELEGATED_KEY_ID_PREFIX = 'key_mcp_'

export type ApiKeyIdentity = {
  id: string
  kind?: string | null
  name?: string | null
}

/**
 * True for MCP OAuth anchors. Prefer `kind`; fall back to the id prefix so
 * rows minted before the kind column (or before Cloud sets it) still stay
 * out of the user's api_keys allowance.
 */
export function isMcpDelegatedApiKey(key: ApiKeyIdentity): boolean {
  if (key.kind === MCP_DELEGATED_API_KEY_KIND) return true
  if (key.kind === USER_API_KEY_KIND) return false
  return key.id.startsWith(MCP_DELEGATED_KEY_ID_PREFIX)
}

/** User-minted ingest keys only — the units the api_keys plan cap counts. */
export function countsTowardApiKeyAllowance(key: ApiKeyIdentity): boolean {
  return !isMcpDelegatedApiKey(key)
}

/** Label shown next to delegated rows in project Config → API keys. */
export function mcpDelegatedConnectionLabel(key: ApiKeyIdentity): string {
  const base = (key.name?.trim() || MCP_DELEGATED_API_KEY_NAME).replace(/\s*\(delegated\)\s*$/i, '').trim()
  return `Connection · ${base || 'MCP'}`
}
