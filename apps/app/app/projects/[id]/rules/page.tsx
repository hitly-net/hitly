import { and, eq } from 'drizzle-orm'
import { redirect } from 'next/navigation'
import { projectRules } from '@hitly/db/schema'
import { deleteProjectRule } from '@/actions/projects'
import { AppShell } from '@/components/app-shell'
import { ProjectTabs } from '@/components/project-tabs'
import { ProjectHeading, ProjectStatusBanner } from '@/components/project-status-banner'
import { canAdminProject } from '@/lib/rbac'
import { requireVisibleProject } from '@/lib/project-page'
import { requireDb, requireTenantWorkspaceId } from '@/lib/tenant'
import { withAppTenant } from '@/lib/context'

export const metadata = { title: 'Rules' }

export default async function ProjectRulesPage({ params }: { params: Promise<{ id: string }> }) {
  return withAppTenant(async () => {
  const { id } = await params
  const { project, access } = await requireVisibleProject(id)
  if (!canAdminProject(access)) redirect(`/projects/${id}`)
  const rules = await requireDb()
    .select()
    .from(projectRules)
    .where(and(eq(projectRules.projectId, id), eq(projectRules.workspaceId, requireTenantWorkspaceId())))

  return (
    <AppShell project={{ id: project.id, name: project.name }}>
      <ProjectHeading name={project.name} status={project.status} />
      <ProjectTabs projectId={id} current="Rules" />
      <ProjectStatusBanner status={project.status} />
      <div className="mt-4 max-w-xl">
        <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Planned — Rules are not fully built yet.</p>
        <p className="mt-1 text-sm text-zinc-500">
          Matching rules already apply to new requests: they set the reviewer SLA and the notification channel.
          Assignee overrides do nothing yet. Creating new rules is disabled; existing rules below still apply and can
          be deleted.
        </p>
      </div>

      <ul className="mt-8 max-w-xl divide-y divide-zinc-200 dark:divide-zinc-800">
        {rules.length === 0 ? (
          <li className="text-sm text-zinc-500">No rules. Default SLA and email channel apply.</li>
        ) : (
          rules.map((rule) => (
            <li key={rule.id} className="flex items-start justify-between gap-3 py-3 text-sm">
              <div>
                <p className="font-medium">
                  {rule.name}{' '}
                  <span className="font-normal text-zinc-500">priority {rule.priority}</span>
                </p>
                <p className="mt-1 font-mono text-xs text-zinc-500">{JSON.stringify(rule.match)}</p>
                <p className="font-mono text-xs text-zinc-500">{JSON.stringify(rule.actions)}</p>
              </div>
              <form action={deleteProjectRule.bind(null, id, rule.id)}>
                <button type="submit" className="text-xs text-zinc-500 hover:text-red-600">
                  Delete
                </button>
              </form>
            </li>
          ))
        )}
      </ul>
    </AppShell>
  )
  })
}
