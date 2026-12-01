import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Platform } from 'react-native'
import Constants from 'expo-constants'
import { createHitlyClient, probeInstance } from '../api/hitly-client'
import { CLOUD_BASE_URL, CLOUD_LABEL, decideIncomingLink, instanceConfigForUrl, isCloudUrl, sameOrigin } from '../config'
import { deleteItem, getItem, setItem } from '../storage'
import type { AttentionLink, InstanceConfig, SessionUser, WorkspaceRow } from '../types'

const INSTANCE_KEY = 'hitly.instance'
const TOKEN_KEY = 'hitly.token'
const USER_KEY = 'hitly.user'
const WORKSPACE_KEY = 'hitly.workspaceId'
const PENDING_KEY = 'hitly.pendingLink'
const LAST_HOSTED_KEY = 'hitly.lastHostedUrl'

type SessionContextValue = {
  ready: boolean
  instance: InstanceConfig | null
  lastHostedUrl: string | null
  token: string | null
  user: SessionUser | null
  workspaceId: string | null
  workspaces: WorkspaceRow[]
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
  acceptMismatch: () => Promise<void>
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
  const [lastHostedUrl, setLastHostedUrl] = useState<string | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [user, setUser] = useState<SessionUser | null>(null)
  const [workspaceId, setWorkspaceId] = useState<string | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([])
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
        return
      }
      const data = await api.workspaces()
      setWorkspaces(data.workspaces)
      if (data.currentId && data.currentId !== workspaceId) await persistWorkspace(data.currentId)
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
      const storedLastHosted = await getItem(LAST_HOSTED_KEY)
      if (cancelled) return
      setInstance(storedInstance)
      setLastHostedUrl(storedLastHosted)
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
    refreshWorkspaces(client).catch(() => undefined)
  }, [client, ready, refreshWorkspaces, token])

  const chooseCloud = useCallback(async () => {
    await persistInstance({ baseUrl: CLOUD_BASE_URL, label: CLOUD_LABEL })
  }, [persistInstance])

  const chooseHosted = useCallback(
    async (url: string) => {
      const next = await probeInstance(url)
      await persistInstance(next)
      // Remember explicit self-hosted choices so the hosted form can
      // prefill them after sign-out (hitly-net/hitly#251). Deep-link
      // retargets are not "chosen" URLs and never write this.
      if (!isCloudUrl(next.baseUrl)) {
        setLastHostedUrl(next.baseUrl)
        await setItem(LAST_HOSTED_KEY, next.baseUrl)
      }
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
      await client.setWorkspace(id)
      await persistWorkspace(id)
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
      const decision = decideIncomingLink({
        signedIn: Boolean(token),
        signedBaseUrl: instance?.baseUrl ?? null,
        linkBaseUrl: link.instanceUrl,
      })
      if (decision.action === 'mismatch') {
        setMismatch(link)
        return 'mismatch'
      }
      if (decision.action === 'login' && decision.targetBaseUrl) {
        // Signed out: the link's instance is the sign-in target, not a
        // mismatch. Retarget instead of showing the dialog (hitly-net/hitly#251).
        if (!instance || !sameOrigin(instance.baseUrl, decision.targetBaseUrl)) {
          await persistInstance(instanceConfigForUrl(decision.targetBaseUrl))
        }
      }
      await setPendingLink(link)
      return decision.action
    },
    [instance, persistInstance, setPendingLink, token],
  )

  // "Switch to <instance>" on the mismatch dialog: follow the link by
  // signing out of the current session and queuing it for post-sign-in.
  const acceptMismatch = useCallback(async () => {
    if (!mismatch?.instanceUrl) return
    await persistInstance(instanceConfigForUrl(mismatch.instanceUrl))
    await clearSession()
    await setPendingLink(mismatch)
    setMismatch(null)
  }, [clearSession, mismatch, persistInstance, setPendingLink])

  const value: SessionContextValue = {
    ready,
    instance,
    lastHostedUrl,
    token,
    user,
    workspaceId,
    workspaces,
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
    acceptMismatch,
    resolveAttentionLink,
  }

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession() {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used within SessionProvider')
  return value
}
