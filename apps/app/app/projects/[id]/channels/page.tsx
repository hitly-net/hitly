import { and, eq } from 'drizzle-orm'
import { redirect } from 'next/navigation'
import { projectChannels } from '@hitly/db/schema'
import { toggleProjectChannel } from '@/actions/projects'
import { AppShell } from '@/components/app-shell'
import { ProjectTabs } from '@/components/project-tabs'
import { ProjectHeading, ProjectStatusBanner } from '@/components/project-status-banner'
import { canAdminProject } from '@/lib/rbac'
import { requireVisibleProject } from '@/lib/project-page'
import { requireDb, requireTenantWorkspaceId } from '@/lib/tenant'
import { withAppTenant } from '@/lib/context'

export const metadata = { title: 'Channels' }

export default async function ProjectChannelsPage({ params }: { params: Promise<{ id: string }> }) {
  return withAppTenant(async () => {
  const { id } = await params
  const { project, access } = await requireVisibleProject(id)
  if (!canAdminProject(access)) redirect(`/projects/${id}`)
  const channels = await requireDb()
    .select()
    .from(projectChannels)
    .where(and(eq(projectChannels.projectId, id), eq(projectChannels.workspaceId, requireTenantWorkspaceId())))

  return (
    <AppShell project={{ id: project.id, name: project.name }}>
      <ProjectHeading name={project.name} status={project.status} />
      <ProjectTabs projectId={id} current="Channels" />
      <ProjectStatusBanner status={project.status} />
      <div className="mt-4 max-w-xl">
        <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Planned — only email works today.</p>
        <p className="mt-1 text-sm text-zinc-500">
          Disabling email stops assignees being notified about new requests for this project. Slack and Telegram are
          not implemented and do nothing. Every project is created with email enabled.
        </p>
      </div>
      <ul className="mt-6 max-w-xl divide-y divide-zinc-200 dark:divide-zinc-800">
        {channels.map((channel) => (
          <li key={channel.id} className="flex items-center justify-between py-3 text-sm">
            <div>
              <p className="font-medium capitalize">{channel.type}</p>
              <p className="text-xs text-zinc-500">{channel.enabled ? 'Enabled' : 'Disabled'}</p>
            </div>
            <form action={toggleProjectChannel.bind(null, id, channel.id, !channel.enabled)}>
              <button type="submit" disabled={project.status === 'archived'} className="text-xs underline disabled:opacity-50">
                {channel.enabled ? 'Disable' : 'Enable'}
              </button>
            </form>
          </li>
        ))}
      </ul>
    </AppShell>
  )
  })
}
