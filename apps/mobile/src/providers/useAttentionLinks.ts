import { useCallback, useEffect } from 'react'
import * as Linking from 'expo-linking'
import { useRouter } from 'expo-router'
import { parseAttentionLink } from '../linking'
import { useSession } from './SessionProvider'
import type { AttentionLink } from '../types'

export function useAttentionLinks() {
  const { resolveAttentionLink } = useSession()
  const router = useRouter()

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
