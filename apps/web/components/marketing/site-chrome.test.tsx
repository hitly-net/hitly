/**
 * Render test for the site chrome (header/footer) sign-up CTAs
 * (issue #283, GA guard from #265).
 *
 * Since #265 the header and footer carry the primary self-serve entry
 * points: "Create an account" → ${CLOUD_URL}/signup and "Log in" →
 * ${CLOUD_URL}/login. These leaves pin those hrefs and reject any
 * waitlist-era href, so a regression to the waitlist funnel fails the
 * matching named leaf (header → C4, footer → C5).
 *
 * Run with: yarn workspace @hitly/web test
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CLOUD_URL } from '@/lib/cloud'
import { SiteFooter, SiteHeader } from './site-chrome'

// Components under @hitly/ui consumers are compiled outside this app's
// tsconfig when run under tsx, with the classic JSX runtime.
Object.assign(globalThis, { React })

function hrefs(markup: string): string[] {
  return [...markup.matchAll(/href="([^"]*)"/g)].map((match) => match[1])
}

function assertCloudCtas(markup: string) {
  assert.ok(markup.includes(`href="${CLOUD_URL}/signup"`), 'missing Cloud sign-up CTA')
  assert.ok(markup.includes(`href="${CLOUD_URL}/login"`), 'missing Cloud log-in CTA')
  assert.ok(!/#waitlist/i.test(markup), 'waitlist anchor must be gone')
  for (const href of hrefs(markup)) {
    assert.ok(!/waitlist/i.test(href), `waitlist-era href must be gone: ${href}`)
  }
}

test('site header sign-up CTA links to Cloud signup and never to the waitlist (#283 C4)', () => {
  assertCloudCtas(renderToStaticMarkup(React.createElement(SiteHeader)))
})

test('site footer sign-up CTA links to Cloud signup and never to the waitlist (#283 C5)', () => {
  assertCloudCtas(renderToStaticMarkup(React.createElement(SiteFooter)))
})
