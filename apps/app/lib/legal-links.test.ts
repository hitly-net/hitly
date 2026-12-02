/**
 * Pins for the Cloud legal links (issue #269): the canonical URL constants,
 * public-origin hygiene for every file that renders legal links, and the
 * shared new-tab assertion used by the AuthLayout and AppSidebar render
 * tests. Legal links must always resolve to the public hitly.net origin —
 * no TEST, staging, or private hosts may appear in these files.
 *
 * Run with: yarn workspace @hitly/app test
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { LEGAL_NOTICE_URL, PRIVACY_URL, TERMS_URL } from './legal-links'

/** Shared with components/auth-layout.test.tsx and components/app-sidebar.test.tsx. */
export function assertOpensInNewTab(anchor: HTMLElement | null, label: string) {
  assert.ok(anchor, `${label} link must render`)
  assert.equal(anchor.getAttribute('target'), '_blank', `${label} must open in a new tab`)
  const rel = anchor.getAttribute('rel') ?? ''
  assert.ok(rel.split(/\s+/).includes('noopener'), `${label} rel must include noopener`)
  assert.ok(rel.split(/\s+/).includes('noreferrer'), `${label} rel must include noreferrer`)
}

const LEGAL_URLS = [LEGAL_NOTICE_URL, PRIVACY_URL, TERMS_URL] as const

test('legal link targets are pinned to the public hitly.net origin (#269)', () => {
  assert.equal(LEGAL_NOTICE_URL, 'https://hitly.net/legal')
  assert.equal(PRIVACY_URL, 'https://hitly.net/legal/privacy')
  assert.equal(TERMS_URL, 'https://hitly.net/legal/terms')
  for (const url of LEGAL_URLS) {
    assert.ok(url.startsWith('https://hitly.net/'), `${url} must be https on the public origin`)
  }
})

test('legal-link files carry no TEST, staging, or private hosts (#269)', () => {
  const files = [
    'lib/legal-links.ts',
    'components/auth-layout.tsx',
    'components/app-sidebar.tsx',
    'app/signup/page.tsx',
    'app/signup/page.test.tsx',
    'components/auth-layout.test.tsx',
    'components/app-sidebar.test.tsx',
  ]
  const banned: Array<[RegExp, string]> = [
    [/cloud-test\./i, 'a cloud-test host'],
    [/\binterweb\b/i, 'an internal host word'],
    [/\bqnap\b/i, 'an internal host word'],
    [/\blocalhost\b/i, 'localhost'],
    [/127\.0\.0\.1/, 'a loopback address'],
    [/\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/, 'an RFC1918 IP'],
    [/http:\/\//i, 'a plain-HTTP URL'],
  ]
  for (const file of files) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    for (const [re, why] of banned) {
      const hit = re.exec(text)
      assert.ok(!hit, `${file} must not contain ${why} (found ${hit?.[0]})`)
    }
  }
})
