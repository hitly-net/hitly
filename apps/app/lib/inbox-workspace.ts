type InboxMembership = { id: string; name: string }

/**
 * Explicit inbox bookmarks must not use the normal cookie fallback for an
 * unknown ID. The caller supplies live session memberships from getAppContext.
 * Merely opening a link does not change the active workspace.
 */
export function resolveInboxWorkspace(
  memberships: readonly InboxMembership[],
  currentId: string,
  requestedId?: string | string[],
): { kind: 'current'; workspaceId?: string } | { kind: 'switch'; workspace: InboxMembership } | { kind: 'not-found' } {
  if (requestedId === undefined) return { kind: 'current' }
  if (typeof requestedId !== 'string' || !requestedId) return { kind: 'not-found' }
  const requested = memberships.find((membership) => membership.id === requestedId)
  if (!requested) return { kind: 'not-found' }
  if (requested.id === currentId) return { kind: 'current', workspaceId: requested.id }
  return { kind: 'switch', workspace: { id: requested.id, name: requested.name } }
}
