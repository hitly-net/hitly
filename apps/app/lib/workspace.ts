import { and, eq, sql } from 'drizzle-orm'
import { defaultWorkspacePlan } from '@hitly/cloud/auth/providers'
import { edition } from '@hitly/cloud'
import { memberships, users, workspaces } from '@hitly/db/schema'
import { newId, slugify } from './ids'
import { requireDb } from './tenant'
import type { WorkspaceMembership } from './workspace-selection'

export async function bootstrapUserWorkspaces(user: { id: string; name: string; email: string }) {
  const database = requireDb()
  const existing = await database
    .select({ id: memberships.id })
    .from(memberships)
    .where(eq(memberships.userId, user.id))
    .limit(1)
  if (existing.length === 0) {
    const workspaceId = newId('ws').slice(0, 36)
    await database.insert(workspaces).values({
      id: workspaceId,
      name: `${user.name}'s workspace`,
      slug: `${slugify(user.name)}-${workspaceId.slice(-8)}`,
      plan: defaultWorkspacePlan,
    })
    await database.insert(memberships).values({
      id: newId('mem').slice(0, 36),
      workspaceId,
      userId: user.id,
      role: 'owner',
    })
    await edition.onWorkspaceCreated?.(workspaceId)
  }

  // Workspace invites are accepted only through the tokenised link in the
  // invite email (lib/invites.ts). They are no longer applied by matching the
  // account email here: that let anyone who signed up with an address (no
  // proof of ownership) join the workspaces it had been invited to.
}

/**
 * The one order a user's memberships are listed in, shared by the web app
 * context, the REST session workspace, and GET /api/v1/workspaces
 * (issue #250). Before this there was no ORDER BY at all, so "my current
 * workspace" was whichever row Postgres returned first — a user who owned a
 * team workspace kept landing in their empty personal space.
 *
 * Admin-capable (owner/admin) first, then most recently used, then the oldest
 * membership, then the workspace id so the result is stable when everything
 * above ties. The tie-break is the *workspace* id, not the membership row id:
 * that is the key the JavaScript mirror sorts on, so the two orders agree
 * rather than diverging on the last comparison.
 * The JavaScript mirror, for callers that already hold the rows, is
 * lib/workspace-selection.ts:compareWorkspaceMemberships; the two must agree.
 */
export const MEMBERSHIP_ORDER = [
  sql`(case when ${memberships.role} in ('owner', 'admin') then 0 else 1 end)`,
  sql`${memberships.lastUsedAt} desc nulls last`,
  sql`${memberships.createdAt} asc`,
  sql`${workspaces.id} asc`,
]

export async function listUserWorkspaces(userId: string): Promise<WorkspaceMembership[]> {
  const database = requireDb()
  return database
    .select({
      id: workspaces.id,
      name: workspaces.name,
      slug: workspaces.slug,
      plan: workspaces.plan,
      role: memberships.role,
      lastUsedAt: memberships.lastUsedAt,
      createdAt: memberships.createdAt,
    })
    .from(memberships)
    .innerJoin(workspaces, eq(memberships.workspaceId, workspaces.id))
    .where(eq(memberships.userId, userId))
    .orderBy(...MEMBERSHIP_ORDER)
}

/**
 * Record that this membership was just selected, so the fallback in
 * {@link pickCurrentWorkspace} puts it next. Called from the web switcher and
 * from POST /api/v1/workspaces/current. A no-op when the user is not a member
 * (the update simply matches nothing).
 */
export async function touchWorkspaceUsed(userId: string, workspaceId: string) {
  const database = requireDb()
  await database
    .update(memberships)
    .set({ lastUsedAt: new Date() })
    .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)))
}

export async function findUserByEmail(email: string) {
  const database = requireDb()
  const rows = await database.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1)
  return rows[0] ?? null
}
