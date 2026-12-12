import { Suspense } from 'react'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { switchWorkspace } from '@/actions/workspace'
import { AppShell } from '@/components/app-shell'
import { WorkItemFilters } from '@/components/work-item-filters'
import { WorkItemList } from '@/components/work-item-list'
import { getAppContext } from '@/lib/context'
import { listInboxItemsForWeb } from '@/lib/inbox'
import { inboxFilterStorageKey, listFiltersHref, parseListFilters } from '@/lib/list-filters'
import { resolveInboxWorkspace } from '@/lib/inbox-workspace'

export const metadata = { title: 'Inbox' }

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ scope?: string; q?: string; projectId?: string; workspaceId?: string | string[] }>
}) {
  const query = await searchParams
  const { scope, q, projectId } = parseListFilters(query)
  const { workspace, user, role, workspaces } = await getAppContext()
  const target = resolveInboxWorkspace(workspaces, workspace.id, query.workspaceId)
  if (target.kind === 'not-found') notFound()
  if (target.kind === 'switch') {
    const next = listFiltersHref('/inbox', { scope, q, projectId }, target.workspace.id)
    return (
      <AppShell>
        <h1 className="text-2xl font-semibold">Open {target.workspace.name} inbox</h1>
        <p className="mt-2 text-sm text-zinc-500">
          Switching workspaces changes the active workspace across HITLy tabs. Confirm to open this inbox.
        </p>
        <form action={switchWorkspace.bind(null, target.workspace.id, next)}>
          <button type="submit" className="mt-4 rounded-md bg-zinc-900 px-4 py-2 text-white dark:bg-zinc-100 dark:text-zinc-900">
            Open workspace inbox
          </button>
        </form>
      </AppShell>
    )
  }
  const { items, hasMore } = await listInboxItemsForWeb({
    workspaceId: workspace.id,
    userId: user.id,
    workspaceRole: role,
    scope,
    q: q || undefined,
    projectId,
  })
  const filtered = Boolean(q || scope !== 'all' || projectId)

  return (
    <AppShell>
      <h1 className="text-2xl font-semibold">Inbox</h1>
      <p className="mt-2 text-sm text-zinc-500">
        {projectId
          ? 'Work items for the selected project, newest first.'
          : 'Work items from all projects in this workspace, newest first.'}
      </p>
      <Suspense>
        <WorkItemFilters
          storageKey={inboxFilterStorageKey(workspace.id)}
          basePath="/inbox"
          workspaceId={target.workspaceId}
          scope={scope}
          q={q}
          projectId={projectId}
        />
      </Suspense>
      <WorkItemList
        items={items}
        hasMore={hasMore}
        showProjectName
        hrefFor={(item) => `/inbox/${item.id}`}
        empty={
          <div className="mt-8 rounded-xl border border-dashed border-zinc-300 p-10 text-center text-sm text-zinc-500">
            {filtered ? (
              'No matching work items.'
            ) : (
              <>
                No work items yet. Create a{' '}
                <Link href="/projects" className="underline">
                  project
                </Link>{' '}
                and ingest from Mastra.
              </>
            )}
          </div>
        }
      />
    </AppShell>
  )
}
