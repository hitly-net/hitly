import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const mcpDoc = readFileSync(join(here, '../content/docs/mcp.mdx'), 'utf8')
const grokDoc = readFileSync(join(here, '../content/integrations/grok-bot.mdx'), 'utf8')
const httpDoc = readFileSync(join(here, '../content/integrations/http.mdx'), 'utf8')
const mcpServerSrc = readFileSync(join(here, '../../mcp/src/server.ts'), 'utf8')

// A registered callback can be opted in to receive decisions for asks created
// without a callback_url, so an unqualified "no callback is made" is false.
// The docs must scope the no-callback case to the caller (the bot/requester
// gets nothing and must poll) and point at the operator opt-in instead.
test('mcp docs scope the no-callback_url case to the caller and note the opt-in', () => {
  assert.match(mcpDoc, /If you do \*\*not\*\* pass it, HITLy sends \*\*no callback to you\*\*/, 'the callback_url bullet must scope no-callback to the caller')
  assert.ok(
    !/If you do \*\*not\*\* pass it, HITLy sends \*\*no callback at all\*\*/.test(mcpDoc),
    'the callback_url bullet must not claim no callback is made at all',
  )
  assert.match(mcpDoc, /opt a \*registered\* callback in/, 'the callback_url bullet must point at the registered-callback opt-in')
  assert.ok(
    !/no callback is sent at all/i.test(mcpDoc),
    'the page must never claim no callback is sent at all: an operator can opt a registered callback in',
  )
  assert.match(mcpDoc, /Receive decisions with no callback_url"?\*?\*?, off by default/, 'the opt-in label and default-off must be documented')
  assert.match(mcpDoc, /asks that do pass a `callback_url` are unaffected and never fan out/, 'exact-match non-fan-out must be documented')
})

test('grok-bot docs tell the bot to poll and never promise it a fan-out callback', () => {
  assert.match(grokDoc, /[Nn]o `?callback_url`? means no callback to you/, 'the no-URL rule must be scoped to the bot')
  assert.match(grokDoc, /must poll/, 'a bot without a callback_url must be told to poll')
  assert.match(grokDoc, /never wakes you/, 'the registered-callback opt-in must be documented as never waking the bot')
  assert.match(
    grokDoc,
    /When callback_url is omitted, no callback is made to you, so read the outcome with get_decision\./,
    'the standing-instructions block must scope the no-callback case to the caller',
  )
  assert.ok(
    !/When callback_url is omitted, no callback is made\. The callback is a notification/.test(grokDoc),
    'the standing-instructions block must not claim no callback is made at all',
  )
})

test('grok-bot docs quote the server instructions verbatim from apps/mcp', () => {
  const match = mcpServerSrc.match(/instructions:\s*'([^']+)'/)
  assert.ok(match, 'server.ts must define a single-quoted instructions string')
  assert.ok(grokDoc.includes(match[1]), 'the quoted instructions block must match server.ts verbatim')
})

test('http docs document the fan-out opt-in, retry dedupe, and decisions-only delivery', () => {
  assert.match(httpDoc, /"Receive decisions with no callback_url", off by default/, 'the opt-in label and default must be documented')
  assert.match(httpDoc, /never falls back to the request host or the browser origin/, 'the no-guessing rule must stay documented')
  assert.match(httpDoc, /A fan-out retry re-sends to every opted-in callback/, 'retry fan-out to every opted-in callback must be documented')
  assert.match(httpDoc, /must dedupe on that id/, 'receivers must be told to dedupe on the shared event id')
  assert.match(httpDoc, /same event id \(`x-hitly-event-id`, `webhook-id`, and body `event_id`\)/, 'the shared event id fields must be named')
  assert.match(httpDoc, /Only decisions fan out/, 'decisions-only fan-out must be documented')
  assert.match(httpDoc, /Expiry, cancellation, and ignored asks send \*\*nothing\*\* to opted-in registrations/, 'non-decision events must be documented as never fanning out')
  assert.match(httpDoc, /the token never rides along/, 'the per-request cb_auth_token must be documented as absent from fan-out')
})
