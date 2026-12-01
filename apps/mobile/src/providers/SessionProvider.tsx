import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Platform } from 'react-native'
import Constants from 'expo-constants'
import { createHitlyClient, probeInstance } from '../api/hitly-client'
import { CLOUD_BASE_URL } from '../config'
import { deleteItem, getItem, setItem } from '../storage'
import type { AttentionLink, InstanceConfig, SessionUser, WorkspaceRow } from '../types'

const INSTANCE_KEY = 'hitly.instance'
const TOKEN_KEY = 'hitly.token'
const USER_KEY = 'hitly.user'
const WORKSPACE_KEY = 'hitly.workspaceId'
const PENDING_KEY = 'hitly.pendingLink'

type SessionContextValue = {
  ready: boolean
  instance: InstanceConfig | null
  token: string | null
  user: SessionUser | null
  workspaceId: string | null
  workspaces: WorkspaceRow[]
  /** Why the last workspace load or switch failed, or null. Surfaced, not swallowed (issue #250). */
  workspacesError: string | null
  pendingLink: AttentionLink | null
  mismatch: AttentionLink | null
  signupEnabled: boolean
  client: ReturnType<typeof createHitlyClient> | null
  chooseCloud: () => Promise<void>
  chooseHosted: (url: string) => Promise<void>
  signIn: (email: string, password: string) => Promise<void>
  signUp: (name: string, email: string, password: string) => Promise<void>
  signOut: () => Promise<void>
  setWorkspace: (id: string) => Promise<void>
  refreshWorkspaces: () => Promise<void>
  setPendingLink: (link: AttentionLink | null) => Promise<void>
  consumePendingLink: () => Promise<AttentionLink | null>
  clearMismatch: () => void
  resolveAttentionLink: (link: AttentionLink) => Promise<'open' | 'login' | 'mismatch'>
}

const SessionContext = createContext<SessionContextValue | null>(null)

async function readJson<T>(key: string): Promise<T | null> {
  const raw = await getItem(key)
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [instance, setInstance] = useState<InstanceConfig | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [user, setUser] = useState<SessionUser | null>(null)
  const [workspaceId, setWorkspaceId] = useState<string | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([])
  const [workspacesError, setWorkspacesError] = useState<string | null>(null)
  const [pendingLink, setPendingLinkState] = useState<AttentionLink | null>(null)
  const [mismatch, setMismatch] = useState<AttentionLink | null>(null)
  const [signupEnabled, setSignupEnabled] = useState(true)

  const persistInstance = useCallback(async (next: InstanceConfig | null) => {
    setInstance(next)
    if (next) {
      await setItem(INSTANCE_KEY, JSON.stringify(next))
      const api = createHitlyClient({ baseUrl: next.baseUrl })
      const status = await api.signupStatus().catch(() => ({ signupEnabled: true }))
      setSignupEnabled(status.signupEnabled)
    } else {
      await deleteItem(INSTANCE_KEY)
      setSignupEnabled(true)
    }
  }, [])

  const persistAuth = useCallback(async (nextToken: string | null, nextUser: SessionUser | null) => {
    setToken(nextToken)
    setUser(nextUser)
    if (nextToken) await setItem(TOKEN_KEY, nextToken)
    else await deleteItem(TOKEN_KEY)
    if (nextUser) await setItem(USER_KEY, JSON.stringify(nextUser))
    else await deleteItem(USER_KEY)
  }, [])

  const persistWorkspace = useCallback(async (id: string | null) => {
    setWorkspaceId(id)
    if (id) await setItem(WORKSPACE_KEY, id)
    else await deleteItem(WORKSPACE_KEY)
  }, [])

  // Token the currently rendered session holds. A 401 may only clear the
  // session if it belongs to that same token: a stale in-flight request from
  // before a re-sign-in must not wipe the session the user re-established.
  const tokenRef = useRef<string | null>(token)
  tokenRef.current = token

  /** Drop token, user, selected workspace and workspace list (keeps instance). */
  const clearSession = useCallback(async () => {
    await persistAuth(null, null)
    await persistWorkspace(null)
    setWorkspaces([])
    setWorkspacesError(null)
  }, [persistAuth, persistWorkspace])

  const setPendingLink = useCallback(async (link: AttentionLink | null) => {
    setPendingLinkState(link)
    if (link) await setItem(PENDING_KEY, JSON.stringify(link))
    else await deleteItem(PENDING_KEY)
  }, [])

  const client = useMemo(() => {
    if (!instance) return null
    // Device/channel hint for evidence `client` (hitl-spec 5.3: device data only
    // in our evidence format). Best-effort: version comes from the Expo config.
    const appVersion =
      Constants.expoConfig?.version ??
      (Constants.expoConfig?.extra as { version?: string } | undefined)?.version ??
      undefined
    return createHitlyClient({
      baseUrl: instance.baseUrl,
      token,
      workspaceId,
      platform: Platform.OS === 'android' ? 'android' : 'ios',
      ...(appVersion ? { appVersion } : {}),
      onUnauthorized: () => {
        // Expired/revoked session: drop it so AuthGate/(tabs) redirect to
        // sign-in. Guarded on token identity so a stale in-flight 401 cannot
        // clear a session the user re-established in the meantime.
        if (tokenRef.current === token) void clearSession()
      },
    })
  }, [instance, token, workspaceId, clearSession])

  const refreshWorkspaces = useCallback(
    async (api = client) => {
      if (!api || !token) {
        setWorkspaces([])
        setWorkspacesError(null)
        return
      }
      try {
        const data = await api.workspaces()
        setWorkspaces(data.workspaces)
        setWorkspacesError(null)
        if (data.currentId && data.currentId !== workspaceId) await persistWorkspace(data.currentId)
      } catch (err) {
        // The picker would otherwise stay empty with no explanation (issue #250),
        // so the failure is kept in state for the workspace screen to show.
        setWorkspacesError(err instanceof Error ? err.message : 'Could not load your workspaces')
      }
    },
    [client, persistWorkspace, token, workspaceId],
  )

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const storedInstance = await readJson<InstanceConfig>(INSTANCE_KEY)
      const storedToken = await getItem(TOKEN_KEY)
      const storedUser = await readJson<SessionUser>(USER_KEY)
      const storedWorkspace = await getItem(WORKSPACE_KEY)
      const storedPending = await readJson<AttentionLink>(PENDING_KEY)
      if (cancelled) return
      setInstance(storedInstance)
      setToken(storedToken)
      setUser(storedUser)
      setWorkspaceId(storedWorkspace)
      setPendingLinkState(storedPending)
      if (storedInstance) {
        const api = createHitlyClient({ baseUrl: storedInstance.baseUrl })
        const status = await api.signupStatus().catch(() => ({ signupEnabled: true }))
        if (!cancelled) setSignupEnabled(status.signupEnabled)
      }
      setReady(true)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!ready || !client || !token) return
    // Failures land in `workspacesError` (surfaced by WorkspacePicker), so this
    // does not need a catch that would hide them.
    void refreshWorkspaces(client)
  }, [client, ready, refreshWorkspaces, token])

  const chooseCloud = useCallback(async () => {
    await persistInstance({ baseUrl: CLOUD_BASE_URL, label: 'HITLy Cloud' })
  }, [persistInstance])

  const chooseHosted = useCallback(
    async (url: string) => {
      const next = await probeInstance(url)
      await persistInstance(next)
    },
    [persistInstance],
  )

  const signIn = useCallback(
    async (email: string, password: string) => {
      if (!instance) throw new Error('Choose Cloud or a hosted URL first')
      const api = createHitlyClient({ baseUrl: instance.baseUrl })
      const data = await api.signIn(email, password)
      await persistAuth(data.token, data.user)
    },
    [instance, persistAuth],
  )

  const signUp = useCallback(
    async (name: string, email: string, password: string) => {
      if (!instance) throw new Error('Choose Cloud or a hosted URL first')
      const api = createHitlyClient({ baseUrl: instance.baseUrl })
      const data = await api.signUp(name, email, password)
      await persistAuth(data.token, data.user)
    },
    [instance, persistAuth],
  )

  const signOut = useCallback(async () => {
    await clearSession()
  }, [clearSession])

  const setWorkspace = useCallback(
    async (id: string) => {
      if (!client) return
      try {
        await client.setWorkspace(id)
        await persistWorkspace(id)
        setWorkspacesError(null)
      } catch (err) {
        // Stay pointed at the previous workspace — the header and the cookie both
        // still say the old one — and say why in the picker's banner.
        setWorkspacesError(err instanceof Error ? err.message : 'Could not switch workspace')
      }
    },
    [client, persistWorkspace],
  )

  const consumePendingLink = useCallback(async () => {
    const link = pendingLink
    await setPendingLink(null)
    return link
  }, [pendingLink, setPendingLink])

  const resolveAttentionLink = useCallback(
    async (link: AttentionLink): Promise<'open' | 'login' | 'mismatch'> => {
      if (link.instanceUrl && instance && !urlsMatch(instance.baseUrl, link.instanceUrl)) {
        setMismatch(link)
        return 'mismatch'
      }
      if (!token) {
        await setPendingLink(link)
        return 'login'
      }
      await setPendingLink(link)
      return 'open'
    },
    [instance, setPendingLink, token],
  )

  const value: SessionContextValue = {
    ready,
    instance,
    token,
    user,
    workspaceId,
    workspaces,
    workspacesError,
    pendingLink,
    mismatch,
    signupEnabled,
    client,
    chooseCloud,
    chooseHosted,
    signIn,
    signUp,
    signOut,
    setWorkspace,
    refreshWorkspaces: () => refreshWorkspaces(),
    setPendingLink,
    consumePendingLink,
    clearMismatch: () => setMismatch(null),
    resolveAttentionLink,
  }

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

function urlsMatch(a: string, b: string) {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return a.replace(/\/+$/, '') === b.replace(/\/+$/, '')
  }
}

export function useSession() {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used within SessionProvider')
  return value
}
