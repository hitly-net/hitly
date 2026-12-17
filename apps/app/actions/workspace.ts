'use server'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { WORKSPACE_COOKIE, getAppContext } from '@/lib/context'
import { canManageWorkspace } from '@/lib/rbac'
import { safeReturnPath } from '@/lib/safe-return'
import { touchWorkspaceUsed } from '@/lib/workspace'
import { parseWorkspaceSettings, saveWorkspaceSettings } from '@/lib/workspace-settings'

export async function switchWorkspace(workspaceId: string, nextPath = '/') {
  const { user, workspaces: list } = await getAppContext()
  if (!list.some((item) => item.id === workspaceId)) {
    throw new Error('Not a member of that workspace')
  }
  const cookieStore = await cookies()
  cookieStore.set(WORKSPACE_COOKIE, workspaceId, { path: '/', sameSite: 'lax' })
  try {
    // Feeds the workspace-selection fallback (lib/workspace-selection.ts) so a
    // returning user lands where they last worked. The cookie already carries
    // the choice, so a failed recency write must not block the switch.
    await touchWorkspaceUsed(user.id, workspaceId)
  } catch (error) {
    console.error('[hitly workspace]', error instanceof Error ? error.message : error)
  }
  revalidatePath('/')
  // The caller-supplied destination is honoured only when it is a same-site
  // path (hitly#353); anything else lands on the default page.
  redirect(safeReturnPath(nextPath) ?? '/')
}

export async function updateWorkspace(formData: FormData) {
  const { workspace, role } = await getAppContext()
  if (!canManageWorkspace(role)) {
    throw new Error('Only workspace admins can update workspace settings')
  }
  const parsed = parseWorkspaceSettings({
    name: formData.get('name'),
    timezone: formData.get('timezone'),
    sla: formData.get('sla'),
  })
  if ('error' in parsed) throw new Error(parsed.error)
  await saveWorkspaceSettings(workspace.id, parsed)
  revalidatePath('/settings/workspace')
}
