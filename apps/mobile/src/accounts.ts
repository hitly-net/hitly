import { sameOrigin } from './config'
import type { AttentionLink, InstanceConfig, SessionUser } from './types'

// Multi-account session store (hitly#209). Pure module: no React, no expo
// imports — storage is injected so node:test can run it against a memory
// shim. Persistence goes through the storage adapter, which is SecureStore
// on native (storage.native.ts) and localStorage on web.

/** Storage adapter matching src/storage.ts / src/storage.native.ts. */
export type AccountStorage = {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  deleteItem(key: string): Promise<void>
}

export const ACCOUNTS_KEY = 'hitly.accounts'
export const ACTIVE_ACCOUNT_KEY = 'hitly.activeAccountId'
// Legacy single-session keys. Only read during migration; never written again.
export const LEGACY_INSTANCE_KEY = 'hitly.instance'
export const LEGACY_TOKEN_KEY = 'hitly.token'
export const LEGACY_USER_KEY = 'hitly.user'
export const LEGACY_WORKSPACE_KEY = 'hitly.workspaceId'

export type StoredAccount = {
  /** Stable local id (not the server user id — same user on two instances is two accounts). */
  id: string
  instance: InstanceConfig
  user: SessionUser
  token: string
  /** Last workspace selected for THIS account; never shared across accounts. */
  workspaceId: string | null
}

export type StoredSession = {
  accounts: StoredAccount[]
  activeAccountId: string | null
}

export const EMPTY_SESSION: StoredSession = { accounts: [], activeAccountId: null }

/** Two accounts are the same identity when the instance origin and user id match. */
export function sameAccount(a: StoredAccount, b: StoredAccount) {
  return a.user.id === b.user.id && sameOrigin(a.instance.baseUrl, b.instance.baseUrl)
}

function accountHost(account: StoredAccount) {
  try {
    return new URL(account.instance.baseUrl).host
  } catch {
    return account.instance.baseUrl
  }
}

export function accountLabel(account: StoredAccount): { title: string; subtitle: string } {
  return {
    title: account.user.name || account.user.email,
    subtitle: account.instance.label || accountHost(account),
  }
}

function isValidAccount(value: unknown): value is StoredAccount {
  if (!value || typeof value !== 'object') return false
  const a = value as Partial<StoredAccount>
  return (
    typeof a.id === 'string' &&
    typeof a.token === 'string' &&
    !!a.instance &&
    typeof a.instance.baseUrl === 'string' &&
    !!a.user &&
    typeof a.user.id === 'string' &&
    (a.workspaceId === null || typeof a.workspaceId === 'string')
  )
}

function parseAccounts(raw: string | null): StoredAccount[] | null {
  if (!raw) return null
  try {
    const data = JSON.parse(raw) as { accounts?: unknown }
    if (!Array.isArray(data.accounts)) return null
    return data.accounts.filter(isValidAccount)
  } catch {
    return null
  }
}

function parseUser(raw: string | null): SessionUser | null {
  if (!raw) return null
  try {
    const user = JSON.parse(raw) as Partial<SessionUser>
    if (typeof user.id === 'string' && typeof user.email === 'string') {
      return { id: user.id, name: user.name ?? user.email, email: user.email }
    }
    return null
  } catch {
    return null
  }
}

function parseInstance(raw: string | null): InstanceConfig | null {
  if (!raw) return null
  try {
    const instance = JSON.parse(raw) as Partial<InstanceConfig>
    if (typeof instance.baseUrl === 'string') {
      return { baseUrl: instance.baseUrl, label: instance.label ?? instance.baseUrl }
    }
    return null
  } catch {
    return null
  }
}

let idCounter = 0
function defaultCreateId() {
  idCounter += 1
  return `acc-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export async function saveStoredSession(storage: AccountStorage, session: StoredSession): Promise<void> {
  await storage.setItem(ACCOUNTS_KEY, JSON.stringify({ accounts: session.accounts }))
  if (session.activeAccountId) await storage.setItem(ACTIVE_ACCOUNT_KEY, session.activeAccountId)
  else await storage.deleteItem(ACTIVE_ACCOUNT_KEY)
}

function normalize(session: StoredSession): StoredSession {
  const active = session.accounts.find((a) => a.id === session.activeAccountId) ?? session.accounts[0] ?? null
  return { accounts: session.accounts, activeAccountId: active ? active.id : null }
}

/**
 * Read the stored session, migrating the legacy single-session keys
 * (hitly.token/hitly.user/hitly.workspaceId) into one account when the new
 * keys are absent. The legacy instance key is kept — it is the sign-in
 * screen's remembered instance. Partial legacy state (token without user,
 * unparseable JSON) is treated as signed out.
 */
export async function loadStoredSession(
  storage: AccountStorage,
  createId: () => string = defaultCreateId,
): Promise<StoredSession> {
  const storedAccounts = parseAccounts(await storage.getItem(ACCOUNTS_KEY))
  if (storedAccounts) {
    const activeAccountId = await storage.getItem(ACTIVE_ACCOUNT_KEY)
    return normalize({ accounts: storedAccounts, activeAccountId })
  }

  const [legacyToken, legacyUserRaw, legacyInstanceRaw, legacyWorkspace] = await Promise.all([
    storage.getItem(LEGACY_TOKEN_KEY),
    storage.getItem(LEGACY_USER_KEY),
    storage.getItem(LEGACY_INSTANCE_KEY),
    storage.getItem(LEGACY_WORKSPACE_KEY),
  ])
  const user = parseUser(legacyUserRaw)
  const instance = parseInstance(legacyInstanceRaw)
  if (!legacyToken || !user || !instance) return EMPTY_SESSION

  const account: StoredAccount = {
    id: createId(),
    instance,
    user,
    token: legacyToken,
    workspaceId: legacyWorkspace || null,
  }
  const session: StoredSession = { accounts: [account], activeAccountId: account.id }
  await saveStoredSession(storage, session)
  await Promise.all([
    storage.deleteItem(LEGACY_TOKEN_KEY),
    storage.deleteItem(LEGACY_USER_KEY),
    storage.deleteItem(LEGACY_WORKSPACE_KEY),
  ])
  return session
}

/**
 * Add (or replace) an account and make it active. Same identity
 * (origin + user id) replaces in place, keeping list position — a re-login
 * refreshes the token rather than duplicating the account.
 */
export function addAccount(session: StoredSession, account: StoredAccount, createId: () => string = defaultCreateId): StoredSession {
  const withId: StoredAccount = account.id ? account : { ...account, id: createId() }
  const index = session.accounts.findIndex((a) => sameAccount(a, withId))
  const accounts =
    index >= 0
      ? session.accounts.map((a, i) => (i === index ? { ...withId, id: a.id } : a))
      : [...session.accounts, withId]
  const active = accounts.find((a) => a.id === (index >= 0 ? session.accounts[index].id : withId.id))
  return { accounts, activeAccountId: active ? active.id : null }
}

/**
 * Remove an account. Returns the removed account (so callers can unregister
 * side effects, e.g. push tokens) and the next session. When the active
 * account is removed, the most recently added remaining account becomes
 * active; removing the last account signs the device out.
 */
export function removeAccount(session: StoredSession, accountId: string): { next: StoredSession; removed: StoredAccount | null } {
  const removed = session.accounts.find((a) => a.id === accountId) ?? null
  const accounts = session.accounts.filter((a) => a.id !== accountId)
  let activeAccountId = session.activeAccountId
  if (activeAccountId === accountId) {
    activeAccountId = accounts.length > 0 ? accounts[accounts.length - 1].id : null
  }
  return { next: { accounts, activeAccountId }, removed }
}

export function setActiveAccount(session: StoredSession, accountId: string): StoredSession {
  if (!session.accounts.some((a) => a.id === accountId)) return session
  return { ...session, activeAccountId: accountId }
}

export function setAccountWorkspace(session: StoredSession, accountId: string, workspaceId: string | null): StoredSession {
  return {
    ...session,
    accounts: session.accounts.map((a) => (a.id === accountId ? { ...a, workspaceId } : a)),
  }
}

export function getActiveAccount(session: StoredSession): StoredAccount | null {
  return session.accounts.find((a) => a.id === session.activeAccountId) ?? null
}

/**
 * Which signed-in accounts a deep link / push belongs to.
 * - With a userId (push data): match that user on the link's instance.
 * - With only an instanceUrl: match accounts on that origin.
 * - With neither (host-less hitly:// link): any account matches, so a
 *   single-account user keeps today's "open" behavior.
 */
export function findAccountsForLink(
  session: StoredSession,
  link: AttentionLink,
): { active: StoredAccount | null; candidates: StoredAccount[] } {
  const matches = session.accounts.filter((account) => {
    if (link.userId) {
      if (account.user.id !== link.userId) return false
      return link.instanceUrl ? sameOrigin(account.instance.baseUrl, link.instanceUrl) : true
    }
    if (!link.instanceUrl) return true
    return sameOrigin(account.instance.baseUrl, link.instanceUrl)
  })
  const active =
    matches.find((a) => a.id === session.activeAccountId) ?? null
  return { active, candidates: matches }
}
