import { CLOUD_BASE_URL, SCHEME, normalizeBaseUrl } from './config'
import type { AttentionLink } from './types'

export const linkingPrefixes = [`${SCHEME}://`, CLOUD_BASE_URL]

export function parseAttentionLink(url: string | null | undefined): AttentionLink | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    const hostParam = parsed.searchParams.get('host') ?? undefined
    const inbox = parsed.pathname.match(/\/inbox\/([^/]+)\/?$/)
    if (inbox?.[1]) {
      return {
        approvalId: decodeURIComponent(inbox[1]),
        instanceUrl: hostParam ? normalizeBaseUrl(hostParam) : `${parsed.protocol}//${parsed.host}`,
      }
    }
    if (parsed.protocol === `${SCHEME}:` && parsed.hostname === 'inbox' && parsed.pathname.length > 1) {
      return {
        approvalId: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
        instanceUrl: hostParam ? normalizeBaseUrl(hostParam) : undefined,
      }
    }
  } catch {
    return null
  }
  return null
}

// Web inbox deep links that select a workspace (hitly#352, links from #349/#350):
// /inbox?workspaceId=<id> and the hitly:// variant. Item links (/inbox/<id>) are
// parseAttentionLink's territory, so anything with a path segment under /inbox is
// deliberately not matched here.
export interface WorkspaceInboxLink {
  workspaceId: string
}

export function parseWorkspaceInboxLink(url: string | null | undefined): WorkspaceInboxLink | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol === `${SCHEME}:`) {
      if (parsed.hostname !== 'inbox') return null
      // Empty or '/' path only — '/apr_123' is an attention link.
      if (parsed.pathname.length > 1) return null
    } else {
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
      if (!/^\/inbox\/?$/.test(parsed.pathname)) return null
    }
    const raw = parsed.searchParams.get('workspaceId')
    if (!raw) return null
    const workspaceId = raw.trim()
    if (!workspaceId) return null
    return { workspaceId }
  } catch {
    return null
  }
}

export type WorkspaceInboxLinkDecision =
  | { action: 'open' }
  | { action: 'confirm'; workspaceName: string }
  | { action: 'unknown' }
  | { action: 'unavailable' }

// Decide what to do with a workspace deep link. Never switches silently:
// an inactive-but-visible workspace requires confirmation, an id outside the
// user's workspace list is rejected, and a failed workspace list is reported
// rather than guessed at.
export function decideWorkspaceInboxLink(
  workspaceId: string,
  activeWorkspaceId: string | null,
  workspaces: readonly { id: string; name: string }[],
  workspacesError: string | null,
): WorkspaceInboxLinkDecision {
  if (workspaceId === activeWorkspaceId) return { action: 'open' }
  const target = workspaces.find((workspace) => workspace.id === workspaceId)
  if (target) return { action: 'confirm', workspaceName: target.name }
  return workspacesError ? { action: 'unavailable' } : { action: 'unknown' }
}

export function parsePushData(data: Record<string, unknown> | undefined): AttentionLink | null {
  if (!data || data.type !== 'approval') return null
  const approvalId =
    typeof data.itemId === 'string'
      ? data.itemId
      : typeof data.approvalId === 'string'
        ? data.approvalId
        : null
  if (!approvalId) return null
  const instanceUrl = typeof data.instanceUrl === 'string' ? normalizeBaseUrl(data.instanceUrl) : undefined
  // Recipient user id (hitly#209): identifies which signed-in account a push
  // is for when several accounts share the device. Absent on older servers.
  const userId = typeof data.userId === 'string' ? data.userId : undefined
  return { approvalId, instanceUrl, ...(userId ? { userId } : {}) }
}
