import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// The mobile suite has no React renderer (see native-push.test.ts), so the
// expired-session flow is pinned at the source level: the client must be
// wired to expire exactly the session that got the 401, the expiry must
// drop that account's token/user/workspace state while keeping the other
// accounts and the chosen instance, and manual sign-out must reuse the same
// removal path (hitly#209).

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'providers', 'SessionProvider.tsx'), 'utf8')
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

test('client is built with an onUnauthorized handler guarded on account+token identity', () => {
  assert.match(
    code,
    /onUnauthorized: \(\) => \{\s*void expireAccount\(id, accountToken\)\s*\}/,
    'every authenticated 401 must route into expireAccount, scoped to the account that held the token',
  )
  // The client is constructed from the active account, so `id`/`accountToken`
  // are that account's identity at request time.
  assert.match(code, /const \{ id, instance: accountInstance, token: accountToken, workspaceId: accountWorkspace \} = activeAccount/)
})

test('expireAccount drops only the expired account and guards on token identity', () => {
  const expire = code.match(/const expireAccount = useCallback\(\s*async \(accountId: string, expectedToken: string\) => \{[\s\S]*?\}, \[[^\]]*\]\)/)
  assert.ok(expire, 'expireAccount must exist as a stable callback')
  // Stale 401s (token already refreshed, or account already gone) must not remove anything.
  assert.match(expire[0], /if \(!current \|\| current\.token !== expectedToken\) return/)
  assert.match(expire[0], /removeAccountFromSession\(sessionRef\.current, accountId\)/)
  assert.match(expire[0], /setWorkspaces\(\[\]\)/)
  // Other accounts' stored sessions survive: removal is single-row and the
  // instance kept for the sign-in screen is never touched here.
  assert.doesNotMatch(expire[0], /INSTANCE_KEY|persistInstance/)
  assert.doesNotMatch(expire[0], /saveStoredSession\(storage, EMPTY_SESSION\)|EMPTY_SESSION/)
})

test('every session change persists through saveStoredSession', () => {
  const apply = code.match(/const applySession = useCallback\(async \(next: StoredSession\) => \{[\s\S]*?\}, \[[^\]]*\]\)/)
  assert.ok(apply, 'applySession must exist as a stable callback')
  assert.match(apply[0], /await saveStoredSession\(storage, next\)/)
})

test('signOut reuses removeAccount so manual sign-out and expiry behave the same', () => {
  assert.match(
    code,
    /const signOut = useCallback\(async \(\) => \{\s*const activeId = sessionRef\.current\.activeAccountId\s*if \(!activeId\) return\s*await removeAccount\(activeId\)/,
  )
})
