/**
 * Pin for the HITLy™ Cloud origin (issue #283, GA guard from #265).
 *
 * Every sign-up / login CTA on the marketing site is built from CLOUD_URL,
 * and the published llms.txt advertises https://cloud.hitly.net/signup.
 * Nothing else in the suite asserts this literal (the render tests compute
 * their expected hrefs from the imported value, and the /cloud redirect pin
 * in legal.test.mts covers WEB_REDIRECTS, not this module), so mutating
 * lib/cloud.ts must fail this named leaf.
 *
 * Run with: yarn workspace @hitly/web test
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

await import('./test/preload.mjs')

const { CLOUD_URL } = await import('@/lib/cloud')

test('CLOUD_URL is pinned to the HITLy™ Cloud origin (#283 C3)', () => {
  assert.equal(CLOUD_URL, 'https://cloud.hitly.net')
})
