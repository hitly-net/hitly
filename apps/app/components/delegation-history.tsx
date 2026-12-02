import type { WorkItemDelegation } from '@/lib/delegations'

/**
 * The chain of hand-offs an open work item has been through (issue #235).
 * Whoever delegated last is the person who decides, so the item has to show
 * how it got to them: who handed it over, to whom, and the note they left.
 */
export function DelegationHistory({ delegations }: { delegations: WorkItemDelegation[] }) {
  if (delegations.length === 0) return null
  return (
    <section className="mt-6 max-w-2xl rounded-md border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-sm font-semibold">Delegation history</h2>
      <ol className="mt-3 space-y-2 text-sm">
        {delegations.map((hop, index) => (
          <li key={`${hop.at.toISOString()}-${hop.toUserId}-${index}`}>
            <span className="text-zinc-500">{hop.at.toLocaleString()}</span>
            {' — '}
            {hop.byName} delegated to {hop.toName}
            {hop.fromName ? ` (from ${hop.fromName})` : ''}
            {hop.note ? <span className="block text-zinc-600 dark:text-zinc-400">“{hop.note}”</span> : null}
          </li>
        ))}
      </ol>
    </section>
  )
}
