/**
 * Channels tab (issue #234): Channels are marked Planned. Only email exists,
 * and it is not decorative — lib/notify.ts filters notifications to enabled
 * projectChannels, so a project whose email channel is disabled stops notifying
 * assignees about new requests. The Enable/Disable toggle is therefore both the
 * thing that can break notifications and the only way to restore them: it stays
 * reachable, and the notice has to say what it really does.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

test('channels page is marked Planned', async () => {
  const content = await readFile(join(__dirname, 'page.tsx'), 'utf-8')

  assert.match(content, /Planned — only email works today\./)
})

test('channels page notice is accurate about what a channel does', async () => {
  const content = await readFile(join(__dirname, 'page.tsx'), 'utf-8')

  // Disabling email is a live behaviour change, not a cosmetic setting.
  assert.match(content, /Disabling email stops assignees being notified/)
  assert.match(content, /not implemented and do nothing/, 'Slack and Telegram must not be implied to work')
  assert.match(content, /created with email enabled/, 'so a fresh project is never silently muted')
})

test('channels page keeps the enable/disable toggle reachable', async () => {
  const content = await readFile(join(__dirname, 'page.tsx'), 'utf-8')

  assert.match(
    content,
    /toggleProjectChannel\.bind\(null, id, channel\.id, !channel\.enabled\)/,
    'the toggle is the only way to restore notifications once email has been disabled',
  )
})
