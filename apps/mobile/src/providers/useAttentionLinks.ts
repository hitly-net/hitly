import { useCallback, useEffect, useState } from 'react'
import { Alert } from 'react-native'
import * as Linking from 'expo-linking'
import { useRouter } from 'expo-router'
import { decideWorkspaceInboxLink, parseAttentionLink, parseWorkspaceInboxLink } from '../linking'
import { clearInboxFilterProject } from '../use-list-filters'
import { useSession } from './SessionProvider'
import type { AttentionLink } from '../types'

// Workspace deep links (issue #352 addendum): the web inbox links
// /inbox?workspaceId=<id> from #349/#350 should open the mobile inbox in that
// workspace. Never switches silently — an inactive workspace asks first, an
// unknown one is visibly rejected, a failed workspace list is reported.
function useWorkspaceInboxLinks() {
  const { ready, token, workspaceId, workspaces, workspacesError, setWorkspace } = useSession()
  const router = useRouter()
  const [pendingWorkspaceId, setPendingWorkspaceId] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    const handle = (url: string | null | undefined) => {
      const link = parseWorkspaceInboxLink(url)
      if (link) setPendingWorkspaceId(link.workspaceId)
    }
    void Linking.getInitialURL().then((initial) => {
      if (mounted) handle(initial)
    })
    const sub = Linking.addEventListener('url', (event) => handle(event.url))
    return () => {
      mounted = false
      sub.remove()
    }
  }, [])

  useEffect(() => {
    if (!pendingWorkspaceId) return
    // Defer until the session has settled (keeps the link across a cold start
    // or a sign-in); then defer until the workspace list can answer the
    // access question — loaded (non-empty) or visibly failed.
    if (!ready || !token) return
    if (workspaces.length === 0 && !workspacesError) return
    const target = pendingWorkspaceId
    setPendingWorkspaceId(null)
    const decision = decideWorkspaceInboxLink(target, workspaceId, workspaces, workspacesError)
    if (decision.action === 'open') {
      router.push('/(tabs)/inbox')
      return
    }
    if (decision.action === 'confirm') {
      Alert.alert('Switch workspace?', `Open your inbox in ${decision.workspaceName}?`, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Switch',
          onPress: () => {
            void (async () => {
              // A workspace switch lands on All projects (issue #352), whether
              // the inbox screen is mounted already or mounts after the switch.
              await clearInboxFilterProject(target)
              const switched = await setWorkspace(target)
              if (switched) router.push('/(tabs)/inbox')
              else
                Alert.alert(
                  'Could not switch workspace',
                  'You are still in your current workspace. Try again from the inbox header.',
                )
            })()
          },
        },
      ])
      return
    }
    if (decision.action === 'unknown') {
      Alert.alert('Workspace not found', 'This link points to a workspace you don\u2019t have access to.')
      return
    }
    Alert.alert('Could not load your workspaces', workspacesError ?? 'Check your connection and try again.')
  }, [pendingWorkspaceId, ready, token, workspaceId, workspaces, workspacesError, setWorkspace, router])
}

export function useAttentionLinks() {
  const { resolveAttentionLink } = useSession()
  const router = useRouter()
  useWorkspaceInboxLinks()

  const openLink = useCallback(
    async (link: AttentionLink) => {
      const result = await resolveAttentionLink(link)
      // 'switch' and 'mismatch' surface as sheets in the root layout; only
      // open/login navigate directly (hitly#209).
      if (result.action === 'open') router.push(`/inbox/${result.link.approvalId}`)
      if (result.action === 'login') router.replace('/(auth)/login')
    },
    [resolveAttentionLink, router],
  )

  useEffect(() => {
    let mounted = true
    void Linking.getInitialURL().then((initial) => {
      if (!mounted) return
      const link = parseAttentionLink(initial)
      if (link) void openLink(link)
    })
    const sub = Linking.addEventListener('url', (event) => {
      const next = parseAttentionLink(event.url)
      if (next) void openLink(next)
    })
    return () => {
      mounted = false
      sub.remove()
    }
  }, [openLink])

  return { openLink }
}
