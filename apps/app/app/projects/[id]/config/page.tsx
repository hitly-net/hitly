import { and, eq } from 'drizzle-orm'
import { redirect } from 'next/navigation'
import { projectApiKeys, projectMemberships, projects, users } from '@hitly/db/schema'
import { ProjectConfigForm } from '@/components/project-config-form'
import { AppShell } from '@/components/app-shell'
import { ProjectApiKeys } from '@/components/project-api-keys'
import { ProjectResumeSecret } from '@/components/project-resume-secret'
import { ProjectWebhookSecret } from '@/components/project-webhook-secret'
import { ProjectTabs } from '@/components/project-tabs'
import { TestEvidenceSink } from '@/components/test-evidence-sink'
import { ProjectLifecyclePanel } from '@/components/project-lifecycle-panel'
import { ProjectHeading, ProjectStatusBanner } from '@/components/project-status-banner'
import { canAdminProject, canManageWorkspace } from '@/lib/rbac'
import { canUseProjectLifecycle } from '@/lib/project-lifecycle'
import { requireVisibleProject } from '@/lib/project-page'
import { publicOriginFields } from '@/lib/project-config'
import { parseMastraFactoryConfig } from '@/lib/mastra-factory-config'
import { ProjectMastraFactoryConfig } from '@/components/project-mastra-factory-config'
import { ensureProjectResumeSecret } from '@/lib/resume-secret'
import { ensureProjectWebhookSecret, WEBHOOK_ROTATION_OVERLAP_SECONDS } from '@/lib/webhook-secret'
import { resumeSecretPrefix } from '@/lib/keys'
import { requireDb, requireTenantWorkspaceId } from '@/lib/tenant'
import { withAppTenant } from '@/lib/context'
import { decodeTenantJson } from '@/lib/tenant-crypto'
import { TierUsageMeter } from '@/components/tier-usage-meter'
import { apiKeyCount, approvalsCreatedThisMonth, tierUsageFor } from '@/lib/tier-enforcement'

export const metadata = { title: 'Config' }

export default async function ProjectConfigPage({ params }: { params: Promise<{ id: string }> }) {
  return withAppTenant(async ({ role, workspace }) => {
  const { id } = await params
  const { project: loaded, access } = await requireVisibleProject(id)
  if (!canAdminProject(access)) redirect(`/projects/${id}`)
  const archived = loaded.status === 'archived'
  const showLifecycle = canManageWorkspace(role)
  const { project, resumeSecret } = await ensureProjectResumeSecret(loaded)

  const database = requireDb()
  const workspaceId = requireTenantWorkspaceId()
  // Monthly decision limit/usage shown where integrations live (this is the
  // surface where the API keys that create decisions are managed).
  const decisionsUsage = await tierUsageFor(
    { plan: workspace.plan },
    'decisions_per_month',
    await approvalsCreatedThisMonth(database, workspaceId),
  )
  // API-key cap is per workspace (the create chokepoint counts by workspace),
  // so the meter shown here reflects workspace-wide key usage.
  const apiKeysUsage = await tierUsageFor(
    { plan: workspace.plan },
    'api_keys',
    await apiKeyCount(database, workspaceId),
  )
  const keys = await database
    .select()
    .from(projectApiKeys)
    .where(and(eq(projectApiKeys.projectId, id), eq(projectApiKeys.workspaceId, workspaceId)))
  const people = await database
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
    })
    .from(projectMemberships)
    .innerJoin(users, eq(projectMemberships.userId, users.id))
    .where(and(eq(projectMemberships.projectId, id), eq(projectMemberships.workspaceId, workspaceId)))

  const credentials = project.credentials as Record<string, unknown>
  const sinkConfig = project.evidenceSinkConfig ? await decodeTenantJson(project.workspaceId, project.evidenceSinkConfig as Record<string, unknown>) : {}
  const appUrl = process.env.BETTER_AUTH_URL ?? 'http://localhost:3001'
  // The webhook ensure reads the RAW stored credentials and may provision a
  // key: re-read the row so it can never rewrite credentials from the stale
  // pre-provision copy if the resume ensure above just wrote a new secret.
  const [freshForWebhook] = await requireDb()
    .select({ id: projects.id, workspaceId: projects.workspaceId, credentials: projects.credentials })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.workspaceId, workspaceId)))
    .limit(1)
  const { activeKey: webhookKey } = await ensureProjectWebhookSecret(freshForWebhook ?? loaded)

  return (
    <AppShell project={{ id: project.id, name: project.name }}>
      <ProjectHeading name={project.name} status={project.status} />
      <ProjectTabs projectId={id} current="Config" />
      <ProjectStatusBanner status={project.status} />

      <ProjectConfigForm
        projectId={id}
        plugin={project.plugin}
        name={project.name}
        description={project.description ?? ''}
        defaultSlaMinutes={project.defaultSlaMinutes}
        defaultAssigneeUserId={project.defaultAssigneeUserId}
        people={people.map((person) => ({
          userId: person.userId,
          name: person.name ?? person.email,
          email: person.email,
        }))}
        origin={publicOriginFields(project.plugin, credentials)}
        evidenceSinkType={
          project.evidenceSinkType === 'http' || project.evidenceSinkType === 's3' ? project.evidenceSinkType : 'none'
        }
        sink={{
          url: String(sinkConfig.url ?? ''),
          endpoint: String(sinkConfig.endpoint ?? ''),
          region: String(sinkConfig.region ?? ''),
          bucket: String(sinkConfig.bucket ?? ''),
          prefix: String(sinkConfig.prefix ?? ''),
          forcePathStyle:
            typeof sinkConfig.forcePathStyle === 'boolean' ? sinkConfig.forcePathStyle : undefined,
        }}
        readOnly={archived}
      />

      {!archived && project.evidenceSinkType === 'http' && typeof sinkConfig.url === 'string' && sinkConfig.url && (
        <div className="mt-3 max-w-xl">
          <TestEvidenceSink projectId={id} />
        </div>
      )}

      {project.plugin === 'mastra-factory' && (
        <>
          <h2 className="mt-10 text-lg font-semibold">Mastra Factory gates</h2>
          <ProjectMastraFactoryConfig
            projectId={id}
            {...parseMastraFactoryConfig(credentials)}
            readOnly={archived}
          />
        </>
      )}

      <h2 className="mt-10 text-lg font-semibold">API keys</h2>
      <TierUsageMeter title="Decisions this month" usage={decisionsUsage} />
      <TierUsageMeter title="API keys (workspace)" usage={apiKeysUsage} />
      <p className="mt-1 text-sm text-zinc-500">
        Authenticate ingest. The secret is shown once when you create or regenerate a key. MCP agent
        connections appear here labelled as connections and can be revoked; they do not use this API key
        allowance (see Settings → Integrations).
      </p>
      <ProjectApiKeys
        projectId={id}
        readOnly={archived}
        upgrade={apiKeysUsage.upgrade}
        keys={keys.map((key) => ({
          id: key.id,
          name: key.name,
          prefix: key.prefix,
          lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
          kind: key.kind === 'mcp_delegated' ? 'mcp_delegated' : 'user',
        }))}
      />

      <h2 className="mt-10 text-lg font-semibold">Resume secret</h2>
      <p className="mt-1 text-sm text-zinc-500">
        HITLY_RESUME_SECRET is independent of ingest API keys. Mastra verifies a signed proof on resume so a guessed
        runId cannot spoof an approval. Rotate if it leaks; update the origin .env and restart.
      </p>
      <ProjectResumeSecret projectId={id} secret={resumeSecret} readOnly={archived} />

      <h2 className="mt-10 text-lg font-semibold">Webhook signing secret</h2>
      <p className="mt-1 text-sm text-zinc-500">
        HITLy HMAC-signs decision callbacks to the origin with this secret ({'HITLY_WEBHOOK_SIGNING_SECRETS'} on the
        origin side). It is a different credential from the resume secret: origin → HITLy polls use the resume secret,
        HITLy → origin callbacks use this one, and rotating one never affects the other. It is also not the
        Callbacks-page registration secret, which authenticates deliveries to operator-registered ask callback URLs
        (Bearer / Standard Webhooks / X-Hub-Signature-256). Reveal is audited. Rotating keeps the previous key
        verifying for {Math.round(WEBHOOK_ROTATION_OVERLAP_SECONDS / 3600)}h so in-flight
        callbacks still verify; update the origin and restart before that window closes.
      </p>
      <ProjectWebhookSecret projectId={id} keyId={webhookKey?.keyId ?? null} readOnly={archived} />

      {showLifecycle ? (
        <ProjectLifecyclePanel
          projectId={id}
          projectName={project.name}
          status={project.status}
          lifecycleAvailable={await canUseProjectLifecycle(workspace)}
        />
      ) : null}

      <h2 className="mt-10 text-lg font-semibold">Origin .env</h2>
      <p className="mt-1 text-sm text-zinc-500">
        Paste into the origin. Reveal or copy the resume and webhook secrets above; API keys are shown once when created.
      </p>
      <pre className="mt-3 max-w-xl overflow-auto rounded-md border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900">{`HITLY_API_URL=${appUrl}
HITLY_PROJECT_ID=${project.id}
HITLY_API_KEY=hitly_…
HITLY_RESUME_SECRET=${resumeSecretPrefix(resumeSecret)}…
HITLY_WEBHOOK_SIGNING_SECRETS=whsec_…`}</pre>
    </AppShell>
  )
  })
}
