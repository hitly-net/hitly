/**
 * Rules tab (issue #234): Rules are marked Planned and new rules cannot be
 * created. Existing rows must stay listed and deletable, because they already
 * affect live approvals — lib/approvals.ts applyRules() takes the first enabled
 * matching rule and uses it for the reviewer SLA and the notification channel.
 * Delete is therefore the only control an admin has over a live rule, so it is
 * pinned here to make removing it a deliberate decision rather than a slip.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

test('rules page is marked Planned', async () => {
  const content = await readFile(join(__dirname, 'page.tsx'), 'utf-8')

  assert.match(content, /Planned — Rules are not fully built yet\./)
  assert.match(content, /Creating new rules is disabled/)
})

test('rules page notice is accurate about what is already live', async () => {
  const content = await readFile(join(__dirname, 'page.tsx'), 'utf-8')

  // Rules are not purely cosmetic: they set SLA and channel for new requests.
  assert.match(content, /already apply to new requests/)
  assert.match(content, /reviewer SLA/)
  assert.match(content, /Assignee overrides do nothing yet/, 'only the assignee override is inert')
})

test('rules page offers no rule-creation path', async () => {
  const content = await readFile(join(__dirname, 'page.tsx'), 'utf-8')

  assert.doesNotMatch(content, /createProjectRule/, 'the create action must not be imported or bound')
  assert.doesNotMatch(content, /Add rule/)
  assert.doesNotMatch(content, /name="slaMinutes"/, 'the create form must be gone, not merely hidden')
})

test('rules page keeps existing rules visible and removable', async () => {
  const content = await readFile(join(__dirname, 'page.tsx'), 'utf-8')

  assert.match(content, /deleteProjectRule\.bind\(null, id, rule\.id\)/)
  assert.match(content, />\s*Delete\s*</, 'the Delete button must stay rendered')
})
