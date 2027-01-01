/**
 * Render tests for the GA legal pages.
 *
 * The page components under app/ are thin compositions (SiteHeader +
 * LegalDoc + SiteFooter + marketingMeta), so the content itself is
 * render-tested through LegalDoc/SiteFooter (the static-render equivalent
 * of a 200) and the page files are pinned by source, mirroring
 * lib/cloud-page.test.mts. Pages can't be imported under tsx directly:
 * they pull in lib/site -> fumadocs .source/server.ts (top-level await),
 * which tsx's CJS transform rejects (see lib/test/preload.mjs).
 *
 * Run with: yarn workspace @hitly/web test
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LEGAL_FOOTER_COPY, SUPPORT_EMAIL, type LegalDocFile } from '@/lib/legal'
import { LegalDoc } from './legal-doc'
import { LEGAL_FOOTER_LINKS, SiteFooter } from './site-chrome'

// Components compiled outside the app's tsconfig under tsx use the classic
// JSX runtime (same shim as pricing.test.tsx).
Object.assign(globalThis, { React })

// terms.md and aup.md carry the body-level [APPLIES-FROM DATE] marker
// (issue #334); LegalDoc loads through loadLegalDoc, which fails closed
// unless the per-document deploy-day date is set.
process.env.LEGAL_TERMS_APPLIES_FROM = '21 January 2027'
process.env.LEGAL_AUP_APPLIES_FROM = '21 January 2027'

const DOCS: ReadonlyArray<{
  file: LegalDocFile
  title: string
  expectText: string
}> = [
  { file: 'privacy', title: 'Privacy Notice', expectText: 'Privacy Notice' },
  { file: 'terms', title: 'Terms of Service', expectText: 'HITLy™ Cloud Terms of Service' },
  { file: 'aup', title: 'Acceptable Use Policy', expectText: 'Acceptable Use Policy' },
  { file: 'dpa', title: 'Data Processing Agreement', expectText: 'Data Processing Agreement' },
  { file: 'subprocessors', title: 'Subprocessors', expectText: 'Subprocessor' },
  { file: 'account-deletion', title: 'Account deletion and data requests', expectText: 'make a data request' },
  { file: 'legal-notice', title: 'Legal notice', expectText: 'Metaspan Ltd' },
]

const PAGE_FILES: ReadonlyArray<{ path: string; file: LegalDocFile; title: string }> = [
  { path: 'app/privacy/page.tsx', file: 'privacy', title: 'Privacy Notice' },
  { path: 'app/terms/page.tsx', file: 'terms', title: 'Terms of Service' },
  { path: 'app/aup/page.tsx', file: 'aup', title: 'Acceptable Use Policy' },
  { path: 'app/dpa/page.tsx', file: 'dpa', title: 'Data Processing Agreement' },
  { path: 'app/subprocessors/page.tsx', file: 'subprocessors', title: 'Subprocessors' },
  { path: 'app/account-deletion/page.tsx', file: 'account-deletion', title: 'Account deletion and data requests' },
  { path: 'app/legal/page.tsx', file: 'legal-notice', title: 'Legal notice' },
]

for (const doc of DOCS) {
  test(`/${doc.file} renders 200-equivalent with its title`, () => {
    const html = renderToStaticMarkup(React.createElement(LegalDoc, { file: doc.file }))
    assert.ok(html.length > 1500, `${doc.file}: substantial render`)
    assert.match(html, /<h1 id="[^"]+"/, `${doc.file}: anchored h1`)
    assert.ok(html.includes(doc.expectText), `${doc.file}: shows "${doc.expectText}"`)
  })
}

for (const page of PAGE_FILES) {
  test(`${page.path}: composes header, legal doc, footer with the right metadata`, () => {
    const source = readFileSync(join(process.cwd(), page.path), 'utf8')
    assert.match(source, /^export const metadata = marketingMeta\(\{$/m, `${page.path}: marketingMeta`)
    assert.match(source, new RegExp(`title: '${page.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}',`), `${page.path}: title`)
    assert.match(source, new RegExp(`<LegalDoc file="${page.file}" />`), `${page.path}: renders the legal doc`)
    assert.match(source, /<SiteHeader \/>/, `${page.path}: site header`)
    assert.match(source, /<SiteFooter \/>/, `${page.path}: site footer`)
  })
}

test('the terms doc anchors section 6 as #6-billing-terms', () => {
  const html = renderToStaticMarkup(React.createElement(LegalDoc, { file: 'terms' }))
  assert.match(html, /<h2 id="6-billing-terms"/)
  assert.ok(html.includes('Billing Terms'))
})

// issue #333 (Part A): the consumer section and the young-people section must
// render with the anchors that other clauses and support links point at.
test('the terms doc anchors new section 14 as #14-consumers-in-the-uk (#333)', () => {
  const html = renderToStaticMarkup(React.createElement(LegalDoc, { file: 'terms' }))
  assert.match(html, /<h2 id="14-consumers-in-the-uk"/)
  assert.ok(html.includes('Consumers in the UK'))
})

test('the privacy notice anchors section 12 as #12-young-people-and-children (#333)', () => {
  const html = renderToStaticMarkup(React.createElement(LegalDoc, { file: 'privacy' }))
  assert.match(html, /<h2 id="12-young-people-and-children"/)
  assert.ok(html.includes('Young people and children'))
})

// issue #334 (Part B): the applies-from notes must render with the
// deploy-day date filled from LEGAL_<DOC>_APPLIES_FROM, never raw brackets.
test('the terms doc renders the Part B applies-from note with the filled date (#334)', () => {
  const html = renderToStaticMarkup(React.createElement(LegalDoc, { file: 'terms' }))
  assert.ok(html.includes('<strong>Changes in this version.</strong>'), 'terms: applies-from note renders with its bold lead-in')
  assert.ok(html.includes('apply to you from 21 January 2027'), 'terms: date filled from LEGAL_TERMS_APPLIES_FROM')
  assert.ok(!html.includes('[APPLIES-FROM DATE]'), 'terms: no raw marker renders')
})

test('the AUP renders the Part B responsibilities line and applies-from note (#334)', () => {
  const html = renderToStaticMarkup(React.createElement(LegalDoc, { file: 'aup' }))
  assert.ok(
    html.includes('Decide carefully who gets approval rights.'),
    'aup: the approval-rights responsibilities line renders',
  )
  assert.ok(html.includes('applies to you from 21 January 2027'), 'aup: date filled from LEGAL_AUP_APPLIES_FROM')
  assert.ok(!html.includes('[APPLIES-FROM DATE]'), 'aup: no raw marker renders')
})

test('the legal notice page ships the approved VAT number', () => {
  const html = renderToStaticMarkup(React.createElement(LegalDoc, { file: 'legal-notice' }))
  assert.ok(html.includes('VAT number: GB 420056447'))
})

test('every legal render is free of forbidden content', () => {
  for (const doc of DOCS) {
    let html = renderToStaticMarkup(React.createElement(LegalDoc, { file: doc.file }))
    // URL/hostname/webhook forms of n8n are banned on every page without
    // exception; n8n itself no longer appears in any legal text.
    for (const re of [/\bn8n[._-]\w+/i, /https?:\/\/\S*n8n\S*/i, /\bn8n\.io\b/i]) {
      assert.ok(!re.test(html), `${doc.file}: must not render an n8n URL/hostname form`)
    }
    if (doc.file === 'legal-notice') {
      // Strip ONLY the Legal-approved registered mark sentence (r9.8)
      // before the marker ban; any other ® still fails the scan below.
      const approvedSentence = /<p[^>]*>HITLy® is a registered trade mark of Metaspan Ltd in the United Kingdom \(UK00004435292\)\. Other names and logos belong to their owners\.<\/p>/g
      const matches = html.match(approvedSentence) ?? []
      assert.equal(matches.length, 1, 'legal-notice: exactly the approved registered mark sentence renders')
      html = html.replace(approvedSentence, '')
    }
    for (const marker of ['®', '[CONFIRM', '[VAT']) {
      assert.ok(!html.includes(marker), `${doc.file}: must not render "${marker}"`)
    }
    assert.ok(!/INTERNAL/.test(html), `${doc.file}: must not render INTERNAL`)
    // Part B (#334): the applies-from marker is substituted at load; any
    // surviving bracket placeholder in a render is a regression (the class
    // includes hyphens so [APPLIES-FROM DATE] is caught).
    assert.ok(!html.includes('[APPLIES-FROM DATE]'), `${doc.file}: must not render the raw [APPLIES-FROM DATE] marker`)
    const bracket = /\[[A-Z][A-Z0-9 -]+\]/.exec(html)
    assert.ok(!bracket, `${doc.file}: must not render a bracket placeholder (found ${bracket?.[0]})`)
    for (const word of ['cloud-test', 'interweb', 'spark', 'qnap', 'n8n']) {
      assert.ok(!new RegExp(`\\b${word}\\b`, 'i').test(html), `${doc.file}: must not mention ${word}`)
    }
    assert.ok(
      !/\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/.test(html),
      `${doc.file}: no RFC1918 IPs`,
    )
  }
})

test('the site footer carries the legal line, all seven links and support', () => {
  const html = renderToStaticMarkup(React.createElement(SiteFooter))
  assert.ok(html.includes('© 2026 Metaspan Ltd'), 'footer carries the legal-notice copy')
  assert.ok(html.includes('13641200'), 'footer names the company number')
  for (const link of LEGAL_FOOTER_LINKS) {
    assert.ok(html.includes(`href="${link.href}"`), `footer links ${link.href}`)
  }
  assert.equal(LEGAL_FOOTER_LINKS.length, 7, 'exactly the seven legal pages')
  assert.ok(html.includes(`mailto:${SUPPORT_EMAIL}`), 'footer links support@hitly.net')
  assert.ok(html.includes('href="/support"'), 'footer links the public support page (#318)')
  assert.ok(LEGAL_FOOTER_COPY.startsWith('© 2026 Metaspan Ltd'))
})
