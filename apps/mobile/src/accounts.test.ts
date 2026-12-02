import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ACCOUNTS_KEY,
  ACTIVE_ACCOUNT_KEY,
  LEGACY_INSTANCE_KEY,
  LEGACY_TOKEN_KEY,
  LEGACY_USER_KEY,
  LEGACY_WORKSPACE_KEY,
  accountLabel,
  addAccount,
  findAccountsForLink,
  getActiveAccount,
  loadStoredSession,
  removeAccount,
  saveStoredSession,
  setAccountWorkspace,
  setActiveAccount,
  sameAccount,
  type AccountStorage,
  type StoredAccount,
  type StoredSession,
} from './accounts'

function memoryStorage(initial: Record<string, string> = {}): AccountStorage & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial }
  return {
    data,
    async getItem(key) {
      return key in data ? data[key] : null
    },
    async setItem(key, value) {
      data[key] = value
    },
    async deleteItem(key) {
      delete data[key]
    },
  }
}

function account(overrides: Partial<StoredAccount> & { id: string }): StoredAccount {
  return {
    instance: { baseUrl: 'https://cloud.hitly.net', label: 'HITLy Cloud' },
    user: { id: `user-${overrides.id}`, name: `User ${overrides.id}`, email: `${overrides.id}@example.com` },
    token: `token-${overrides.id}`,
    workspaceId: null,
    ...overrides,
  }
}

function session(...accounts: StoredAccount[]): StoredSession {
  const active = accounts[accounts.length - 1]
  return { accounts, activeAccountId: active ? active.id : null }
}

let ids = 0
const createId = () => `id-${(ids += 1)}`

test('loadStoredSession on a fresh device returns no accounts', async () => {
  const storage = memoryStorage()
  assert.deepEqual(await loadStoredSession(storage, createId), { accounts: [], activeAccountId: null })
})

test('migration: legacy single session becomes one active account and legacy keys are deleted', async () => {
  const storage = memoryStorage({
    [LEGACY_INSTANCE_KEY]: JSON.stringify({ baseUrl: 'https://host.example', label: 'host.example' }),
    [LEGACY_TOKEN_KEY]: 'legacy-token',
    [LEGACY_USER_KEY]: JSON.stringify({ id: 'u1', name: 'Ada', email: 'ada@example.com' }),
    [LEGACY_WORKSPACE_KEY]: 'ws-9',
  })
  const loaded = await loadStoredSession(storage, createId)
  assert.equal(loaded.accounts.length, 1)
  const [only] = loaded.accounts
  assert.equal(only.token, 'legacy-token')
  assert.equal(only.instance.baseUrl, 'https://host.example')
  assert.equal(only.user.email, 'ada@example.com')
  assert.equal(only.workspaceId, 'ws-9')
  assert.equal(loaded.activeAccountId, only.id)

  // Persisted under the new keys, legacy session keys gone, instance kept.
  assert.ok(storage.data[ACCOUNTS_KEY])
  assert.equal(storage.data[ACTIVE_ACCOUNT_KEY], only.id)
  assert.ok(!(LEGACY_TOKEN_KEY in storage.data))
  assert.ok(!(LEGACY_USER_KEY in storage.data))
  assert.ok(!(LEGACY_WORKSPACE_KEY in storage.data))
  assert.ok(LEGACY_INSTANCE_KEY in storage.data, 'instance is the sign-in screen\'s remembered host (#251)')

  // Reloading does not migrate again.
  const again = await loadStoredSession(storage, createId)
  assert.deepEqual(again, loaded)
})

test('migration: partial legacy state is treated as signed out', async () => {
  const tokenOnly = memoryStorage({ [LEGACY_TOKEN_KEY]: 't' })
  assert.deepEqual(await loadStoredSession(tokenOnly, createId), { accounts: [], activeAccountId: null })
  assert.ok(!(ACCOUNTS_KEY in tokenOnly.data))

  const badJson = memoryStorage({
    [LEGACY_INSTANCE_KEY]: JSON.stringify({ baseUrl: 'https://host.example', label: 'host' }),
    [LEGACY_TOKEN_KEY]: 't',
    [LEGACY_USER_KEY]: 'not-json',
  })
  assert.deepEqual(await loadStoredSession(badJson, createId), { accounts: [], activeAccountId: null })
})

test('loadStoredSession drops malformed stored accounts and repairs a stale active id', async () => {
  const storage = memoryStorage({
    [ACCOUNTS_KEY]: JSON.stringify({ accounts: [{ id: 'broken' }, account({ id: 'a1' })] }),
    [ACTIVE_ACCOUNT_KEY]: 'does-not-exist',
  })
  const loaded = await loadStoredSession(storage, createId)
  assert.deepEqual(
    loaded.accounts.map((a) => a.id),
    ['a1'],
  )
  assert.equal(loaded.activeAccountId, 'a1')
})

test('addAccount appends and activates; same identity replaces in place', () => {
  const a1 = account({ id: 'a1' })
  const a2 = account({ id: 'a2', user: { id: 'u2', name: 'Two', email: 'two@example.com' } })
  let s = addAccount({ accounts: [], activeAccountId: null }, a1, () => 'x1')
  s = addAccount(s, a2, () => 'x2')
  assert.deepEqual(
    s.accounts.map((a) => a.id),
    ['a1', 'a2'],
  )
  assert.equal(s.activeAccountId, 'a2')

  // Same origin + user id re-login: token refreshed, position and id kept, becomes active.
  const again = addAccount(setActiveAccount(s, 'a1'), { ...a2, token: 'refreshed', id: 'brand-new' }, () => 'x3')
  assert.deepEqual(
    again.accounts.map((a) => a.id),
    ['a1', 'a2'],
  )
  assert.equal(again.accounts[1].token, 'refreshed')
  assert.equal(again.activeAccountId, 'a2')

  // Same user on a different instance is a distinct account.
  const otherInstance = addAccount(again, { ...a2, id: '', instance: { baseUrl: 'https://host.example', label: 'host' } }, () => 'x3')
  assert.deepEqual(
    otherInstance.accounts.map((a) => a.id),
    ['a1', 'a2', 'x3'],
  )
  assert.equal(otherInstance.activeAccountId, 'x3')

  // An account without a pre-set id gets one from the injected generator.
  const generated = addAccount({ accounts: [], activeAccountId: null }, { ...a1, id: '' }, () => 'gen-1')
  assert.deepEqual(
    generated.accounts.map((a) => a.id),
    ['gen-1'],
  )
  assert.equal(generated.activeAccountId, 'gen-1')
})

test('sameAccount compares origin and user id, not label or path', () => {
  const a = account({ id: 'a', user: { id: 'u', name: 'N', email: 'e@x.com' } })
  const sameUser = { ...a, id: 'b', instance: { baseUrl: 'https://cloud.hitly.net/', label: 'Cloud!' } }
  assert.ok(sameAccount(a, sameUser))
  assert.ok(!sameAccount(a, { ...a, user: { ...a.user, id: 'other' } }))
})

test('removeAccount falls back to the most recent remaining account', () => {
  const a1 = account({ id: 'a1' })
  const a2 = account({ id: 'a2' })
  const a3 = account({ id: 'a3' })
  const s = { accounts: [a1, a2, a3], activeAccountId: 'a3' }

  const dropInactive = removeAccount(s, 'a1')
  assert.equal(dropInactive.removed?.id, 'a1')
  assert.equal(dropInactive.next.activeAccountId, 'a3')

  const dropActive = removeAccount(s, 'a3')
  assert.equal(dropActive.removed?.id, 'a3')
  assert.equal(dropActive.next.activeAccountId, 'a2')

  const last = removeAccount({ accounts: [a1], activeAccountId: 'a1' }, 'a1')
  assert.deepEqual(last.next, { accounts: [], activeAccountId: null })

  const missing = removeAccount(s, 'nope')
  assert.equal(missing.removed, null)
  assert.deepEqual(missing.next, s)
})

test('setActiveAccount ignores unknown ids; getActiveAccount reads the active row', () => {
  const s = session(account({ id: 'a1' }), account({ id: 'a2' }))
  assert.equal(setActiveAccount(s, 'nope'), s)
  assert.equal(setActiveAccount(s, 'a1').activeAccountId, 'a1')
  assert.equal(getActiveAccount(s)?.id, 'a2')
})

test('workspace selection is per account', () => {
  const s = session(account({ id: 'a1' }), account({ id: 'a2' }))
  const next = setAccountWorkspace(s, 'a2', 'ws-1')
  assert.equal(next.accounts[1].workspaceId, 'ws-1')
  assert.equal(next.accounts[0].workspaceId, null)
  assert.equal(s.accounts[1].workspaceId, null, 'mutation is pure')
})

test('accountLabel prefers name, falls back to email, labels the instance', () => {
  const named = account({ id: 'a', user: { id: 'u', name: 'Ada Lovelace', email: 'ada@example.com' } })
  assert.deepEqual(accountLabel(named), { title: 'Ada Lovelace', subtitle: 'HITLy Cloud' })
  const anonymous = account({ id: 'b', user: { id: 'u2', name: '', email: 'x@example.com' }, instance: { baseUrl: 'https://host.example', label: '' } })
  assert.deepEqual(accountLabel(anonymous), { title: 'x@example.com', subtitle: 'host.example' })
})

test('findAccountsForLink: userId + instance matches the exact account', () => {
  const a1 = account({ id: 'a1', user: { id: 'u1', name: 'One', email: 'one@x.com' } })
  const a2 = account({ id: 'a2', user: { id: 'u2', name: 'Two', email: 'two@x.com' } })
  const s = { accounts: [a1, a2], activeAccountId: 'a1' }

  const hitActive = findAccountsForLink(s, { approvalId: 'ap1', userId: 'u1', instanceUrl: 'https://cloud.hitly.net' })
  assert.equal(hitActive.active?.id, 'a1')
  assert.deepEqual(hitActive.candidates.map((a) => a.id), ['a1'])

  const hitInactive = findAccountsForLink(s, { approvalId: 'ap1', userId: 'u2', instanceUrl: 'https://cloud.hitly.net' })
  assert.equal(hitInactive.active, null)
  assert.deepEqual(hitInactive.candidates.map((a) => a.id), ['a2'])

  // Right user, wrong instance: no match (mismatch path, not a switch prompt).
  const wrongInstance = findAccountsForLink(s, { approvalId: 'ap1', userId: 'u2', instanceUrl: 'https://other.example' })
  assert.deepEqual(wrongInstance.candidates, [])
})

test('findAccountsForLink: same user on several instances matches by userId alone', () => {
  const cloud = account({ id: 'c', user: { id: 'shared', name: 'Same', email: 'same@x.com' } })
  const hosted = account({
    id: 'h',
    user: { id: 'shared', name: 'Same', email: 'same@x.com' },
    instance: { baseUrl: 'https://host.example', label: 'host.example' },
  })
  const s = { accounts: [cloud, hosted], activeAccountId: 'c' }
  const byUser = findAccountsForLink(s, { approvalId: 'ap', userId: 'shared' })
  assert.deepEqual(byUser.candidates.map((a) => a.id), ['c', 'h'])
  assert.equal(byUser.active?.id, 'c')
})

test('findAccountsForLink: instance-only links match every account on that origin', () => {
  const a1 = account({ id: 'a1' })
  const a2 = account({ id: 'a2' })
  const hosted = account({ id: 'h', instance: { baseUrl: 'https://host.example', label: 'host' } })
  const s = { accounts: [a1, a2, hosted], activeAccountId: 'a2' }

  const onCloud = findAccountsForLink(s, { approvalId: 'ap', instanceUrl: 'https://cloud.hitly.net/approvals/x' })
  assert.deepEqual(onCloud.candidates.map((a) => a.id), ['a1', 'a2'])
  assert.equal(onCloud.active?.id, 'a2')

  const onHosted = findAccountsForLink(s, { approvalId: 'ap', instanceUrl: 'https://host.example' })
  assert.deepEqual(onHosted.candidates.map((a) => a.id), ['h'])
  assert.equal(onHosted.active, null, 'inactive-only match must trigger the switch prompt')

  const nowhere = findAccountsForLink(s, { approvalId: 'ap', instanceUrl: 'https://elsewhere.example' })
  assert.deepEqual(nowhere.candidates, [])
  assert.equal(nowhere.active, null)
})

test('findAccountsForLink: host-less links match any account', () => {
  const only = session(account({ id: 'a1' }))
  const hit = findAccountsForLink(only, { approvalId: 'ap' })
  assert.equal(hit.active?.id, 'a1')

  const multi = session(account({ id: 'a1' }), account({ id: 'a2' }))
  const both = findAccountsForLink(multi, { approvalId: 'ap' })
  assert.deepEqual(both.candidates.map((a) => a.id), ['a1', 'a2'])
  assert.equal(both.active?.id, 'a2')
})

test('saveStoredSession round-trips through loadStoredSession', async () => {
  const storage = memoryStorage()
  const s = session(account({ id: 'a1' }), account({ id: 'a2' }))
  await saveStoredSession(storage, s)
  const loaded = await loadStoredSession(storage, createId)
  assert.deepEqual(loaded, s)

  await saveStoredSession(storage, { accounts: [], activeAccountId: null })
  assert.ok(!(ACCOUNTS_KEY in storage.data) || storage.data[ACCOUNTS_KEY] === '{"accounts":[]}')
  assert.ok(!(ACTIVE_ACCOUNT_KEY in storage.data))
})
