/**
 * Render/source tests for the public support page (issue #318).
 *
 * ChatGPT's app directory and Claude's connectors directory require a
 * public support web page, so /support must exist, be discoverable from
 * the footer, and carry the two help routes (GitHub Issues for
 * open-source/self-hosted, the support email for Cloud account and
 * billing), the integration/MCP reporting checklist, the never-share-
 * API-keys warning, and best-effort response wording with no SLA claim.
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
  // Soft S8 (issue #318 review): the meta description must interpolate the
  // shared SUPPORT_EMAIL, not hardcode the address.
  assert.match(
    pageSource,
    /description:\s*`[^`]*\$\{SUPPORT_EMAIL\}[^`]*`/,
    'meta description interpolates the shared support address',
  )
})

test('the how-to-get-help section links GitHub Issues for OSS/self-hosted', () => {
  // Product decision (issue #318 review): open-source/self-hosted support
  // runs through GitHub Issues. Pinned inside the How-to-get-help section
  // itself, so the link cannot drift to another section or lose its href.
  assert.match(pageSource, /import \{ SUPPORT_EMAIL \} from '@\/lib\/legal'/, 'imports the shared support address')
  const help = text.slice(text.indexOf('id="how-to-get-help"'))
  const helpSection = help.slice(0, help.indexOf('</section>'))
  assert.match(helpSection, /<a href=\{GITHUB_ISSUES_URL\}/, 'section links the GitHub Issues constant')
  assert.match(
    pageSource,
    /const GITHUB_ISSUES_URL = 'https:\/\/github\.com\/hitly-net\/hitly\/issues'/,
    'the issues constant points at the repo issues list',
  )
  assert.match(helpSection, /open-source and self-hosted/i, 'names the OSS/self-hosted audience')
})

test('the How-to-get-help Cloud list item links the support email', () => {
  // Product decision (issue #318 review): Cloud account and billing runs
  // through the shared support email, and that route answers by email.
  const help = text.slice(text.indexOf('id="how-to-get-help"'))
  const helpSection = help.slice(0, help.indexOf('</section>'))
  assert.match(helpSection, /Cloud account and billing/i, 'names the Cloud audience')
  const cloudItem = helpSection.slice(helpSection.indexOf('Cloud account and billing'))
  assert.match(cloudItem, /<a href=\{`mailto:\$\{SUPPORT_EMAIL\}`\}/, 'Cloud item links the support email')
  assert.match(cloudItem, /we reply by email/i, 'the email route replies by email')
})

test('the support page does not send people to a ticket portal', () => {
  // Product decision (issue #318 review): the only channels are the GitHub
  // Issues route and the support email. The help-desk host's public root is
  // not a working portal, so the page must not link it or invite readers to
  // open requests another way; Discussions is not enabled on the repo.
  assert.ok(!pageSource.includes('support.hitly.net'), 'must not link the help-desk host')
  assert.ok(!pageSource.includes('/discussions'), 'must not link GitHub Discussions (not enabled)')
  for (const phrase of [/open a ticket/i, /ticket portal/i, /support desk/i, /\btickets?\b/i]) {
    assert.ok(!phrase.test(text), `must not use portal-style wording: ${phrase}`)
  }
})

test('the support page pins its h1', () => {
  assert.match(pageSource, /<h1\b[^>]*>\s*Support\s*<\/h1>/, 'single h1 titled Support')
  assert.equal((pageSource.match(/<h1\b/g) ?? []).length, 1, 'exactly one h1')
})

test('the support page serves signed-out visitors', () => {
  // No session access of any kind, so the route is statically prerendered
  // and returns 200 without a cookie (verified against `next start`).
  // It is also in MARKETING_ROUTES, so robots allows it (site.test.mts).
  assert.ok(!pageSource.includes('next/headers'), 'no cookie/header access')
  assert.ok(!/\bcookies\s*\(/.test(pageSource), 'no cookies() call')
  assert.ok(!/\bheaders\s*\(/.test(pageSource), 'no headers() call')
  assert.ok(!/\bredirect\s*\(/.test(pageSource), 'no auth redirects')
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

test('the child-report section links the privacy notice §12 young-people anchor', () => {
  const report = text.slice(text.indexOf('id="report-a-child"'))
  const reportSection = report.slice(0, report.indexOf('</section>'))
  assert.match(
    reportSection,
    /href="\/privacy#12-young-people-and-children"/,
    'report section must link /privacy#12-young-people-and-children',
  )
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
