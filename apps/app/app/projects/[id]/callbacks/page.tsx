import { AppShell } from '@/components/app-shell'
import { ProjectCallbacks } from '@/components/project-callbacks'
import { ProjectTabs } from '@/components/project-tabs'
import { ProjectHeading, ProjectStatusBanner } from '@/components/project-status-banner'
import { canAdminProject } from '@/lib/rbac'
import { requireVisibleProject } from '@/lib/project-page'
import { listRegisteredCallbacks } from '@/lib/registered-callbacks'
import { withAppTenant } from '@/lib/context'

export const metadata = { title: 'Callbacks' }

export default async function ProjectCallbacksPage({ params }: { params: Promise<{ id: string }> }) {
  return withAppTenant(async () => {
    const { id } = await params
    const { project, access } = await requireVisibleProject(id)
    // Members can see which URL to hand their connector; only admins edit.
    const callbacks = listRegisteredCallbacks(project.credentials as Record<string, unknown>)

    return (
      <AppShell project={{ id: project.id, name: project.name }}>
        <ProjectHeading name={project.name} status={project.status} />
        <ProjectTabs projectId={id} current="Callbacks" />
        <ProjectStatusBanner status={project.status} />
        <h2 className="mt-6 text-lg font-semibold">Registered callbacks</h2>
        <ProjectCallbacks
          projectId={id}
          callbacks={callbacks}
          readOnly={!canAdminProject(access) || project.status === 'archived'}
        />
      </AppShell>
    )
  })
}
