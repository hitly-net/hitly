import { and, asc, eq, inArray } from 'drizzle-orm'
import { projectEvents, users } from '@hitly/db/schema'

import { requireDb } from './tenant'

/**
 * Delegation history for one work item.
 *
 * Like context opens, a hand-off has no separate table: `delegateApproval`
 * writes a `delegated` row to the project audit log next to the signed
 * `hitly.evidence.v1` event, and this reader renders that log for reviewers.
 * The audit log is prunable by retention while the evidence chain is not, so
 * the history shown here is what survives, not the authoritative record.
 */
export type WorkItemDelegation = {
  at: Date
  byUserId: string
  byName: string
  fromUserId: string | null
  fromName: string | null
  toUserId: string
  toName: string
  note?: string
}

/** Shown when the person has since left the workspace and their row is gone. */
const FORMER_MEMBER = 'Former member'

function nameOf(rows: Map<string, { name: string | null; email: string }>, userId: string): string {
  const person = rows.get(userId)
  return person?.name?.trim() || person?.email || FORMER_MEMBER
}

/** Every hand-off of this item, oldest first. */
export async function loadDelegations(args: {
  approvalId: string
  workspaceId: string
}): Promise<WorkItemDelegation[]> {
  const database = requireDb()
  const rows = await database
    .select({
      createdAt: projectEvents.createdAt,
      payload: projectEvents.payload,
    })
    .from(projectEvents)
    .where(
      and(
        eq(projectEvents.approvalId, args.approvalId),
        eq(projectEvents.workspaceId, args.workspaceId),
        eq(projectEvents.type, 'delegated'),
      ),
    )
    .orderBy(asc(projectEvents.createdAt))

  const hops = rows.flatMap((row) => {
    const payload = row.payload as
      | { fromUserId?: string | null; toUserId?: string; byUserId?: string; note?: string }
      | null
    if (!payload || typeof payload.toUserId !== 'string' || typeof payload.byUserId !== 'string') return []
    return [
      {
        at: row.createdAt,
        byUserId: payload.byUserId,
        fromUserId: typeof payload.fromUserId === 'string' ? payload.fromUserId : null,
        toUserId: payload.toUserId,
        ...(typeof payload.note === 'string' && payload.note ? { note: payload.note } : {}),
      },
    ]
  })
  if (hops.length === 0) return []

  const ids = [...new Set(hops.flatMap((hop) => [hop.byUserId, hop.toUserId, ...(hop.fromUserId ? [hop.fromUserId] : [])]))]
  const people = await database
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(inArray(users.id, ids))
  const names = new Map(people.map((person) => [person.id, { name: person.name, email: person.email }]))

  return hops.map((hop) => ({
    at: hop.at,
    byUserId: hop.byUserId,
    byName: nameOf(names, hop.byUserId),
    fromUserId: hop.fromUserId,
    fromName: hop.fromUserId ? nameOf(names, hop.fromUserId) : null,
    toUserId: hop.toUserId,
    toName: nameOf(names, hop.toUserId),
    ...(hop.note ? { note: hop.note } : {}),
  }))
}
