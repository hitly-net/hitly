/**
 * Render test for AppSidebar (issue #269): the collapsed-safe footer carries
 * direct Legal and Privacy links on every Cloud shell page, and every
 * external footer link (Docs included) opens in a new tab so a user is never
 * navigated away from the work they are engaged in.
 *
 * Run with: yarn workspace @hitly/app test
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import { cleanup, render, screen } from '@testing-library/react'
import { OSS_NAV_ITEMS, type EditionNavItem } from '@hitly/core'
import { WEB_URL } from '../lib/constants'
import { LEGAL_NOTICE_URL, PRIVACY_URL } from '../lib/legal-links'
import { assertOpensInNewTab } from '../lib/legal-links.test'

const NAV: EditionNavItem[] = [{ href: '/inbox', label: 'Inbox' }]

// The brand components ship raw TSX; stub them (same convention as
// app/signup/page.test.tsx stubbing AuthLayout), then import AppSidebar
// lazily inside each test so the mocks are registered first.
mock.module('@hitly/ui', { namedExports: { HitlyWordmark: () => <span aria-label="HITLy" /> } })
mock.module('@hitly/cloud/brand', { namedExports: { CloudMark: () => <span /> } })

async function renderSidebar(nav: EditionNavItem[] = NAV) {
  const { AppSidebar } = await import('./app-sidebar')
  return render(<AppSidebar nav={nav} />)
}

afterEach(() => {
  cleanup()
})

test('the Cloud sidebar carries Legal and Privacy links that open in new tabs (#269)', async () => {
  await renderSidebar()
  const legal = screen.queryByRole('link', { name: 'Legal' })
  const privacy = screen.queryByRole('link', { name: 'Privacy' })
  assertOpensInNewTab(legal, 'Legal')
  assertOpensInNewTab(privacy, 'Privacy')
  assert.equal(legal!.getAttribute('href'), LEGAL_NOTICE_URL)
  assert.equal(privacy!.getAttribute('href'), PRIVACY_URL)
})

test('the sidebar Docs link still opens in a new tab (#269 regression)', async () => {
  await renderSidebar()
  const docs = screen.queryByRole('link', { name: 'Docs' })
  assert.ok(docs, 'Docs link must render')
  assert.equal(docs.getAttribute('href'), `${WEB_URL}/docs`)
  assert.equal(docs.getAttribute('target'), '_blank')
})

/**
 * The staff-only area is deliberately unadvertised: it is reachable only by
 * staff who know it exists, so nothing in the product chrome may point at it.
 * Checked on both the nav data every edition builds from and the rendered
 * links, since a footer addition would bypass the nav list.
 */
test('no navigation entry leads to the staff-only area', async () => {
  for (const item of OSS_NAV_ITEMS) {
    assert.ok(!/^\/admin(\/|$)/.test(item.href), `navigation exposes ${item.href}`)
    assert.doesNotMatch(item.label, /\bstaff\b|\badmin\b/i, `nav label "${item.label}" advertises the staff area`)
  }
  const { container } = await renderSidebar(OSS_NAV_ITEMS)
  const hrefs = [...container.querySelectorAll('a[href]')].map((link) => link.getAttribute('href') ?? '')
  assert.ok(
    hrefs.length > 0,
    'sidebar must render links for this assertion to mean anything',
  )
  for (const href of hrefs) {
    assert.ok(!/^\/admin(\/|$)/.test(href), `rendered sidebar links to ${href}`)
  }
})
