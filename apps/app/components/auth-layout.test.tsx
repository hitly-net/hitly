/**
 * Render test for AuthLayout (issue #269): every auth page (login, signup,
 * MFA, password reset, email verification, invite) carries direct Legal and
 * Privacy links, and every link that leaves Cloud for the marketing site
 * opens in a new tab so the user is never navigated away from the flow they
 * are engaged in.
 *
 * Run with: yarn workspace @hitly/app test
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import { cleanup, render, screen } from '@testing-library/react'
import { WEB_URL } from '../lib/constants'
import { LEGAL_NOTICE_URL, PRIVACY_URL } from '../lib/legal-links'
import { assertOpensInNewTab } from '../lib/legal-links.test'

// The brand components ship raw TSX; stub them (same convention as
// app/signup/page.test.tsx stubbing AuthLayout), then import AuthLayout
// lazily inside each test so the mocks are registered first.
mock.module('@hitly/ui', { namedExports: { HitlyWordmark: () => <span aria-label="HITLy" /> } })
mock.module('@hitly/cloud/brand', { namedExports: { CloudMark: () => <span /> } })

async function renderAuthLayout() {
  const { AuthLayout } = await import('./auth-layout')
  return render(
    <AuthLayout title="Log in">
      <div data-testid="auth-content" />
    </AuthLayout>,
  )
}

afterEach(() => {
  cleanup()
})

test('AuthLayout carries Legal and Privacy links that open in new tabs (#269)', async () => {
  await renderAuthLayout()
  screen.getByTestId('auth-content')
  const legal = screen.queryByRole('link', { name: 'Legal' })
  const privacy = screen.queryByRole('link', { name: 'Privacy' })
  assertOpensInNewTab(legal, 'Legal')
  assertOpensInNewTab(privacy, 'Privacy')
  assert.equal(legal!.getAttribute('href'), LEGAL_NOTICE_URL)
  assert.equal(privacy!.getAttribute('href'), PRIVACY_URL)
})

test('AuthLayout wordmark opens the marketing site in a new tab (#269)', async () => {
  await renderAuthLayout()
  const wordmark = screen.getAllByRole('link').find((a) => a.getAttribute('href') === WEB_URL)
  assert.ok(wordmark, 'the wordmark must link to the marketing site')
  assert.equal(wordmark.getAttribute('target'), '_blank')
  const rel = wordmark.getAttribute('rel') ?? ''
  assert.ok(rel.split(/\s+/).includes('noopener'), 'wordmark rel must include noopener')
  assert.ok(rel.split(/\s+/).includes('noreferrer'), 'wordmark rel must include noreferrer')
})
