import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { Platform } from 'react-native'
import Constants from 'expo-constants'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import { setAppBadge } from '../badge'
import { parsePushData } from '../linking'
import { NotificationContext } from './notification-context'
import { useSession } from './SessionProvider'
import { useAttentionLinks } from './useAttentionLinks'
import { createHitlyClient } from '../api/hitly-client'

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
})

function expoProjectId() {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined
  return Constants.easConfig?.projectId ?? extra?.eas?.projectId
}

function clientFor(account: { baseUrl: string; token: string }) {
  return createHitlyClient({ baseUrl: account.baseUrl, token: account.token })
}

/** What the server was told about one account, so changes become diffs. */
type Registration = { baseUrl: string; token: string; expoToken: string }

export function NativePushProvider({ children }: { children: ReactNode }) {
  const { accounts } = useSession()
  const { openLink } = useAttentionLinks()
  const pushToken = useRef<string | null>(null)
  // Every stored account — active or not — receives pushes on this device
  // (hitly#209). Keyed by account id; re-logins and removals sync as diffs,
  // so a rotated session token re-registers and a signed-out account stops.
  const registered = useRef<Map<string, Registration>>(new Map())

  const sync = useCallback(
    async (expoToken: string | null) => {
      const wanted = new Map(accounts.map((a) => [a.id, { baseUrl: a.instance.baseUrl, token: a.token }]))
      if (expoToken) {
        const platform = Platform.OS === 'ios' ? 'ios' : 'android'
        for (const [id, account] of wanted) {
          const prev = registered.current.get(id)
          if (prev && prev.baseUrl === account.baseUrl && prev.token === account.token && prev.expoToken === expoToken)
            continue
          try {
            await clientFor(account).registerPushToken(expoToken, platform)
            registered.current.set(id, { ...account, expoToken })
          } catch {
            // One unreachable account (e.g. a self-hosted server that is down)
            // must not stop the others; the next sync retries it.
          }
        }
      }
      for (const [id, rec] of registered.current) {
        if (wanted.has(id)) continue
        registered.current.delete(id)
        await clientFor(rec).unregisterPushToken(rec.expoToken).catch(() => undefined)
      }
    },
    [accounts],
  )

  const registerToken = useCallback(
    async (expoPushToken: string) => {
      pushToken.current = expoPushToken
      await sync(expoPushToken)
    },
    [sync],
  )

  const register = useCallback(async () => {
    if (accounts.length === 0 || !Device.isDevice) return
    const existing = await Notifications.getPermissionsAsync()
    let status = existing.status
    if (status !== 'granted') {
      const asked = await Notifications.requestPermissionsAsync()
      status = asked.status
    }
    if (status !== 'granted') return
    if (Platform.OS === 'android') {
      // The notification icon/tint come from the expo-notifications plugin
      // config in app.json (manifest default-notification metadata).
      await Notifications.setNotificationChannelAsync('hitly', {
        name: 'HITLy',
        importance: Notifications.AndroidImportance.DEFAULT,
        lightColor: '#2563eb',
      })
    }
    const projectId = expoProjectId()
    if (!projectId) return
    const expoToken = await Notifications.getExpoPushTokenAsync({ projectId })
    await registerToken(expoToken.data)
  }, [accounts.length, registerToken])

  // Keyed on the account set's content (not identity): adding, removing, or
  // re-logging-in an account re-syncs; workspace-only changes do not.
  const accountsKey = accounts.map((a) => `${a.id}|${a.instance.baseUrl}|${a.token}`).join(',')

  useEffect(() => {
    if (accounts.length === 0) {
      // Signed out of the last account: unregister each account's token
      // server-side and clear the badge. The device's Expo token is kept, so
      // "Add account" re-registers immediately without re-prompting.
      void sync(pushToken.current).catch(() => undefined)
      void setAppBadge(0)
      return
    }
    void register().catch(() => undefined)
  }, [accountsKey, register, sync])

  useEffect(() => {
    const sub = Notifications.addPushTokenListener((next) => {
      if (!next.data || next.data === pushToken.current) return
      void registerToken(next.data).catch(() => undefined)
    })
    return () => sub.remove()
  }, [registerToken])

  useEffect(() => {
    const received = Notifications.addNotificationReceivedListener((notification) => {
      const badge = notification.request.content.badge
      if (typeof badge === 'number') void setAppBadge(badge)
    })
    return () => received.remove()
  }, [])

  useEffect(() => {
    const received = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as Record<string, unknown>
      const link = parsePushData(data)
      if (link) void openLink(link)
    })
    return () => received.remove()
  }, [openLink])

  useEffect(() => {
    let mounted = true
    void Notifications.getLastNotificationResponseAsync().then((last) => {
      if (!mounted || !last) return
      const data = last.notification.request.content.data as Record<string, unknown>
      const link = parsePushData(data)
      if (link) void openLink(link)
    })
    return () => {
      mounted = false
    }
  }, [openLink])

  return (
    <NotificationContext.Provider value={{ register, supported: true, hint: '' }}>
      {children}
    </NotificationContext.Provider>
  )
}
