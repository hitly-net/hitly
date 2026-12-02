import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// The switch prompt is safety-relevant UX (hitly#209): it must carry the
// agreed copy, offer exactly Switch/Cancel, and never open a link or change
// the session on Cancel. Like session-expiry.test.ts, this pins behavior at
// the source level (no React renderer in the mobile suite).

const here = dirname(fileURLToPath(import.meta.url))
const sheet = readFileSync(join(here, 'components', 'nav', 'AccountSwitchSheet.tsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '')
const provider = readFileSync(join(here, 'providers', 'SessionProvider.tsx'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '')

test('switch prompt carries the agreed copy', () => {
  assert.match(sheet, /This approval is for \{label\.title\} \(\{label\.subtitle\}\)\. Switch to that account\?/)
  assert.match(sheet, /<Text style=\{styles\.label\}>Switch<\/Text>/)
  assert.match(sheet, /<Text style=\{styles\.cancelLabel\}>Cancel<\/Text>/)
})

test('Switch changes the account before the link opens', () => {
  assert.match(
    sheet,
    /const link = await acceptSwitch\(accountId\)\s*if \(link\) router\.push\(`\/inbox\/\$\{link\.approvalId\}`\)/,
    'navigation must follow the account switch, not precede it',
  )
})

test('Cancel dismisses the prompt only — no switch, no navigation', () => {
  assert.match(sheet, /<Pressable onPress=\{cancelSwitch\} style=\{styles\.cancel\}>/)
  const cancel = provider.match(/const cancelSwitch = useCallback\(\(\) => \{\s*setSwitchRequest\(null\)\s*\}, \[\]\)/)
  assert.ok(cancel, 'cancelSwitch must only clear the prompt')
  assert.doesNotMatch(cancel[0], /router|switchAccount|setPendingLink/)
})

test('the switch path holds the link in the prompt, not in pendingLink', () => {
  const branch = provider.match(/if \(candidates\.length > 0\) \{[\s\S]*?return \{ action: 'switch'/)
  assert.ok(branch, 'resolveAttentionLink must return a switch action for non-active matching accounts')
  assert.match(branch[0], /setSwitchRequest\(request\)/)
  // A cancelled prompt must leave nothing behind that could open later.
  assert.doesNotMatch(branch[0], /setPendingLink/)
})

test('switching accounts drops the previous account workspace list', () => {
  const switcher = provider.match(/const switchAccount = useCallback\(\s*async \(id: string\) => \{[\s\S]*?\}, \[[^\]]*\]\)/)
  assert.ok(switcher, 'switchAccount must exist as a stable callback')
  assert.match(switcher[0], /setActiveAccount\(sessionRef\.current, id\)/)
  assert.match(switcher[0], /setWorkspaces\(\[\]\)/, 'no workspace may leak across accounts')
})
