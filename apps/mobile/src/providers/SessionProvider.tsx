import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Platform } from 'react-native'
import Constants from 'expo-constants'
import { createHitlyClient, probeInstance } from '../api/hitly-client'
import { CLOUD_BASE_URL, sameOrigin } from '../config'
import { deleteItem, getItem, setItem } from '../storage'
import {
  EMPTY_SESSION,
  addAccount as addAccountToSession,
  findAccountsForLink,
  loadStoredSession,
  removeAccount as removeAccountFromSession,
  saveStoredSession,
  setAccountWorkspace,
  setActiveAccount,
  type AccountStorage,
  type StoredAccount,
  type StoredSession,
} from '../accounts'
import type { AttentionLink, InstanceConfig, SessionUser, WorkspaceRow } from '../types'

// Sign-in screen's remembered instance (#251). Legacy session keys
// (hitly.token/user/workspaceId) live on in accounts.ts for migration only.
const INSTANCE_KEY = 'hitly.instance'
const PENDING_KEY = 'hitly.pendingLink'

const storage: AccountStorage = { getItem, setItem, deleteItem }

/** What a resolved attention link wants the app to do (hitly#209). */
export type AttentionResolution =
  | { action: 'open'; link: AttentionLink }
  | { action: 'login'; link: AttentionLink }
  | { action: 'mismatch'; link: AttentionLink }
  | { action: 'switch'; link: AttentionLink; candidates: StoredAccount[] }

type SwitchRequest = { link: AttentionLink; candidates: StoredAccount[] }

type SessionContextValue = {
  ready: boolean
  /** Instance *selection* for the sign-in / add-account screens. */
  instance: InstanceConfig | null
  /** Instance of the active account (what the signed-in UI is really on). */
  activeInstance: InstanceConfig | null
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
  accounts: StoredAccount[]
  activeAccountId: string | null
  switchRequest: SwitchRequest | null
  chooseCloud: () => Promise<void>
  chooseHosted: (url: string) => Promise<void>
  /** Sign in on the selected instance and add (or refresh) that account. Other accounts are untouched. */
  signIn: (email: string, password: string) => Promise<void>
  signUp: (name: string, email: string, password: string, ageConfirmed: boolean) => Promise<void>
  /** Sign the active account out; other accounts stay signed in. */
  signOut: () => Promise<void>
  switchAccount: (id: string) => Promise<void>
  removeAccount: (id: string) => Promise<void>
  /** Switch to a candidate from the pending switch prompt; returns the link to open. */
  acceptSwitch: (id: string) => Promise<AttentionLink | null>
  /** Dismiss the switch prompt: current account unchanged, link not opened. */
  cancelSwitch: () => void
  setWorkspace: (id: string) => Promise<boolean>
  refreshWorkspaces: () => Promise<void>
  setPendingLink: (link: AttentionLink | null) => Promise<void>
  consumePendingLink: () => Promise<AttentionLink | null>
  clearMismatch: () => void
  resolveAttentionLink: (link: AttentionLink) => Promise<AttentionResolution>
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
  const [session, setSession] = useState<StoredSession>(EMPTY_SESSION)
  const [instance, setInstance] = useState<InstanceConfig | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([])
  const [workspacesError, setWorkspacesError] = useState<string | null>(null)
  const [pendingLink, setPendingLinkState] = useState<AttentionLink | null>(null)
  const [mismatch, setMismatch] = useState<AttentionLink | null>(null)
  const [signupEnabled, setSignupEnabled] = useState(true)
  const [switchRequest, setSwitchRequest] = useState<SwitchRequest | null>(null)

  // Latest session for stale-request guards and async callbacks that must not
  // read a captured (possibly superseded) snapshot.
  const sessionRef = useRef<StoredSession>(session)
  sessionRef.current = session
  const switchRequestRef = useRef<SwitchRequest | null>(switchRequest)
  switchRequestRef.current = switchRequest
  const instanceRef = useRef<InstanceConfig | null>(instance)
  instanceRef.current = instance

  const applySession = useCallback(async (next: StoredSession) => {
    sessionRef.current = next
    setSession(next)
    await saveStoredSession(storage, next)
  }, [])

  const activeAccount = session.accounts.find((a) => a.id === session.activeAccountId) ?? null
  const token = activeAccount?.token ?? null
  const user = activeAccount?.user ?? null
  const workspaceId = activeAccount?.workspaceId ?? null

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

  const setPendingLink = useCallback(async (link: AttentionLink | null) => {
    setPendingLinkState(link)
    if (link) await setItem(PENDING_KEY, JSON.stringify(link))
    else await deleteItem(PENDING_KEY)
  }, [])

  /**
   * Drop the session of ONE account (401 / expiry). Guarded on token
   * identity: a stale in-flight 401 must not expire an account whose token
   * the user already refreshed (e.g. by re-signing in). Other accounts keep
   * their sessions; the next remaining account becomes active.
   */
  const expireAccount = useCallback(
    async (accountId: string, expectedToken: string) => {
      const current = sessionRef.current.accounts.find((a) => a.id === accountId)
      if (!current || current.token !== expectedToken) return
      const { next } = removeAccountFromSession(sessionRef.current, accountId)
      await applySession(next)
      setWorkspaces([])
      setWorkspacesError(null)
    },
    [applySession],
  )

  const client = useMemo(() => {
    if (!activeAccount) return null
    // Device/channel hint for evidence `client` (hitl-spec 5.3: device data only
    // in our evidence format). Best-effort: version comes from the Expo config.
    const appVersion =
      Constants.expoConfig?.version ??
      (Constants.expoConfig?.extra as { version?: string } | undefined)?.version ??
      undefined
    const { id, instance: accountInstance, token: accountToken, workspaceId: accountWorkspace } = activeAccount
    return createHitlyClient({
      baseUrl: accountInstance.baseUrl,
      token: accountToken,
      workspaceId: accountWorkspace,
      platform: Platform.OS === 'android' ? 'android' : 'ios',
      ...(appVersion ? { appVersion } : {}),
      onUnauthorized: () => {
        // Expired/revoked session: drop THIS account so AuthGate/(tabs)
        // redirect to sign-in (or to the next account). Guarded on token
        // identity so a stale in-flight 401 cannot expire a session the user
        // re-established in the meantime.
        void expireAccount(id, accountToken)
      },
    })
  }, [
    activeAccount?.id,
    activeAccount?.instance.baseUrl,
    activeAccount?.token,
    activeAccount?.workspaceId,
    expireAccount,
  ])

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
        const active = sessionRef.current.accounts.find((a) => a.id === sessionRef.current.activeAccountId)
        if (data.currentId && active && active.workspaceId !== data.currentId) {
          await applySession(setAccountWorkspace(sessionRef.current, active.id, data.currentId))
        }
      } catch (err) {
        // The picker would otherwise stay empty with no explanation (issue #250),
        // so the failure is kept in state for the workspace screen to show.
        setWorkspacesError(err instanceof Error ? err.message : 'Could not load your workspaces')
      }
    },
    [client, token, applySession],
  )

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const [stored, storedInstance, storedPending] = await Promise.all([
        loadStoredSession(storage),
        readJson<InstanceConfig>(INSTANCE_KEY),
        readJson<AttentionLink>(PENDING_KEY),
      ])
      if (cancelled) return
      sessionRef.current = stored
      setSession(stored)
      setInstance(storedInstance)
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

  /**
   * Sign in on the selected instance and add (or refresh) that account,
   * making it active. Same identity (origin + user id) refreshes the token
   * in place; every other signed-in account is left untouched — this is
   * also the "add account" path (hitly#209).
   */
  const signIn = useCallback(
    async (email: string, password: string) => {
      if (!instance) throw new Error('Choose Cloud or a hosted URL first')
      const api = createHitlyClient({ baseUrl: instance.baseUrl })
      const data = await api.signIn(email, password)
      const account: StoredAccount = { id: '', instance, user: data.user, token: data.token, workspaceId: null }
      await applySession(addAccountToSession(sessionRef.current, account))
      setWorkspaces([])
      setWorkspacesError(null)
    },
    [instance, applySession],
  )

  const signUp = useCallback(
    async (name: string, email: string, password: string, ageConfirmed: boolean) => {
      if (!instance) throw new Error('Choose Cloud or a hosted URL first')
      const api = createHitlyClient({ baseUrl: instance.baseUrl })
      const data = await api.signUp(name, email, password, ageConfirmed)
      const account: StoredAccount = { id: '', instance, user: data.user, token: data.token, workspaceId: null }
      await applySession(addAccountToSession(sessionRef.current, account))
      setWorkspaces([])
      setWorkspacesError(null)
    },
    [instance, applySession],
  )

  const removeAccount = useCallback(
    async (id: string) => {
      const { next } = removeAccountFromSession(sessionRef.current, id)
      await applySession(next)
      setWorkspaces([])
      setWorkspacesError(null)
    },
    [applySession],
  )

  // Manual sign-out removes only the active account; the next remaining
  // account (if any) becomes active. Same path an expired session takes.
  const signOut = useCallback(async () => {
    const activeId = sessionRef.current.activeAccountId
    if (!activeId) return
    await removeAccount(activeId)
  }, [removeAccount])

  const switchAccount = useCallback(
    async (id: string) => {
      if (!sessionRef.current.accounts.some((a) => a.id === id)) return
      await applySession(setActiveAccount(sessionRef.current, id))
      // Drop the previous account's workspace list; the refresh effect
      // refetches for the new client. Switching is never implicit elsewhere.
      setWorkspaces([])
      setWorkspacesError(null)
      setMismatch(null)
    },
    [applySession],
  )

  const acceptSwitch = useCallback(
    async (id: string): Promise<AttentionLink | null> => {
      const request = switchRequestRef.current
      await switchAccount(id)
      setSwitchRequest(null)
      return request?.link ?? null
    },
    [switchAccount],
  )

  const cancelSwitch = useCallback(() => {
    // No session change, no navigation, no error — the link simply does not open.
    setSwitchRequest(null)
  }, [])

  const setWorkspace = useCallback(
    async (id: string) => {
      if (!client) return false
      const activeId = sessionRef.current.activeAccountId
      if (!activeId) return false
      try {
        await client.setWorkspace(id)
        await applySession(setAccountWorkspace(sessionRef.current, activeId, id))
        setWorkspacesError(null)
        return true
      } catch (err) {
        // Stay pointed at the previous workspace — the header and the cookie both
        // still say the old one — and say why in the picker's banner.
        setWorkspacesError(err instanceof Error ? err.message : 'Could not switch workspace')
        return false
      }
    },
    [client, applySession],
  )

  const consumePendingLink = useCallback(async () => {
    const link = pendingLink
    await setPendingLink(null)
    return link
  }, [pendingLink, setPendingLink])

  const resolveAttentionLink = useCallback(
    async (link: AttentionLink): Promise<AttentionResolution> => {
      const current = sessionRef.current
      const { active, candidates } = findAccountsForLink(current, link)
      if (active) {
        await setPendingLink(link)
        return { action: 'open', link }
      }
      if (candidates.length > 0) {
        // Signed in but not active: ask (never auto-switch). The link is held
        // in the switch request only — Cancel leaves no state behind.
        const request = { link, candidates }
        switchRequestRef.current = request
        setSwitchRequest(request)
        return { action: 'switch', ...request }
      }
      if (current.accounts.length === 0) {
        // Signed out: keep #251's different-instance path against the
        // remembered instance before falling through to sign-in.
        const selected = instanceRef.current
        if (link.instanceUrl && selected && !sameOrigin(selected.baseUrl, link.instanceUrl)) {
          setMismatch(link)
          return { action: 'mismatch', link }
        }
        await setPendingLink(link)
        return { action: 'login', link }
      }
      setMismatch(link)
      return { action: 'mismatch', link }
    },
    [setPendingLink],
  )

  const value: SessionContextValue = {
    ready,
    instance,
    activeInstance: activeAccount?.instance ?? null,
    token,
    user,
    workspaceId,
    workspaces,
    workspacesError,
    pendingLink,
    mismatch,
    signupEnabled,
    client,
    accounts: session.accounts,
    activeAccountId: session.activeAccountId,
    switchRequest,
    chooseCloud,
    chooseHosted,
    signIn,
    signUp,
    signOut,
    switchAccount,
    removeAccount,
    acceptSwitch,
    cancelSwitch,
    setWorkspace,
    refreshWorkspaces: () => refreshWorkspaces(),
    setPendingLink,
    consumePendingLink,
    clearMismatch: () => setMismatch(null),
    resolveAttentionLink,
  }

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession() {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used within SessionProvider')
  return value
}
