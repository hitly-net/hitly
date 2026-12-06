/**
 * Render/source tests for the public support page (issue #318).
 *
 * ChatGPT's app directory and Claude's connectors directory require a
 * public support web page, so /support must exist, be discoverable from
 * the footer, and carry the help channels, the integration/MCP reporting
 * checklist, the never-share-API-keys warning, and best-effort response
 * wording with no SLA claim.
 *
 * Like legal.test.tsx, the page component itself is pinned by source (it
 * imports lib/site → fumadocs .source/server.ts, which tsx's CJS transform
 * rejects); the footer is render-tested through SiteFooter.
 *
 * Run with: yarn workspace @hitly/web test
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SiteFooter } from './site-chrome'

// Components compiled outside the app's tsconfig under tsx use the classic
// JSX runtime (same shim as pricing.test.tsx).
Object.assign(globalThis, { React })

const pageSource = readFileSync(join(process.cwd(), 'app/support/page.tsx'), 'utf8')
// JSX wraps copy across lines; normalise whitespace so phrase checks hold.
const text = pageSource.replace(/\s+/g, ' ')

test('the support page composes the shared site chrome and metadata', () => {
  assert.match(pageSource, /<SiteHeader \/>/, 'site header')
  assert.match(pageSource, /<SiteFooter \/>/, 'site footer')
  assert.match(pageSource, /marketingMeta\(\{/, 'marketingMeta')
  assert.match(pageSource, /title: 'Support',/, 'page title')
  assert.match(pageSource, /path: '\/support'/, 'canonical path')
})

test('the support page lists the help channels', () => {
  assert.ok(text.includes('mailto:${SUPPORT_EMAIL}'), 'support email mailto link')
  assert.match(pageSource, /import \{ SUPPORT_EMAIL \} from '@\/lib\/legal'/, 'imports the shared support address')
  assert.ok(text.includes('https://support.hitly.net/'), 'support desk portal link')
  assert.match(text, /support desk/i, 'support desk named')
})

test('the support page carries the integration/MCP reporting checklist', () => {
  for (const client of ['Mastra', 'Hermes', 'n8n', 'LangGraph', 'Temporal', 'MCP']) {
    assert.ok(text.includes(client), `checklist names the ${client} client`)
  }
  assert.match(text, /exact error message/i, 'exact error requested')
  assert.match(text, /approximate time/i, 'approximate time requested')
  assert.match(text, /timezone/i, 'timezone requested')
  assert.match(text, /request id/i, 'request id requested')
  assert.match(text, /Never include API keys/, 'API-key warning')
  assert.ok(text.includes('hitly_'), 'names the hitly_ key prefix so the warning is concrete')
})

test('the support page points at docs, changelog and releases', () => {
  assert.match(pageSource, /href="\/docs"|href="\/docs"/, 'docs link')
  assert.ok(text.includes('https://github.com/hitly-net/hitly/blob/main/CHANGELOG.md'), 'changelog link')
  assert.ok(text.includes('https://github.com/hitly-net/hitly/releases'), 'releases link')
})

test('the support page is honest about status and response times', () => {
  assert.match(text, /we do not run a public status page/i, 'says there is no public status page')
  assert.ok(!text.includes('status.hitly.net'), 'must not link a status page that does not exist')
  assert.match(text, /best[- ]effort/i, 'best-effort wording')
  assert.match(text, /1–2 business days/, 'typical acknowledgement window')
  for (const claim of ['SLA', 'guarantee']) {
    assert.ok(!new RegExp(claim, 'i').test(text), `must not claim an ${claim}`)
  }
})

test('the support page is public-safe and HITLy™-branded', () => {
  assert.ok(text.includes('HITLy™'), 'HITLy™ branding')
  const banned = [
    /cloud-test\.hitly\.net/,
    /\binternal\./i,
    /\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/,
  ]
  for (const re of banned) {
    assert.ok(!re.test(pageSource), `must not contain internal host/IP form ${re}`)
  }
})

test('the site footer links to the support page', () => {
  const html = renderToStaticMarkup(React.createElement(SiteFooter))
  assert.ok(html.includes('href="/support"'), 'footer links /support')
  assert.ok(html.includes('>Support</a>'), 'footer names the Support link')
})
