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
import type { EditionNavItem } from '@hitly/core'
import { WEB_URL } from '../lib/constants'
import { LEGAL_NOTICE_URL, PRIVACY_URL } from '../lib/legal-links'
import { assertOpensInNewTab } from '../lib/legal-links.test'

const NAV: EditionNavItem[] = [{ href: '/inbox', label: 'Inbox' }]

// The brand components ship raw TSX; stub them (same convention as
// app/signup/page.test.tsx stubbing AuthLayout), then import AppSidebar
// lazily inside each test so the mocks are registered first.
mock.module('@hitly/ui', { namedExports: { HitlyWordmark: () => <span aria-label="HITLy" /> } })
mock.module('@hitly/cloud/brand', { namedExports: { CloudMark: () => <span /> } })

async function renderSidebar() {
  const { AppSidebar } = await import('./app-sidebar')
  return render(<AppSidebar nav={NAV} />)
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
