/**
 * Render test for the home hero's HITLy™ Cloud entry card
 * (issue #283, GA guard from #265).
 *
 * #265 replaced the waitlist form with the self-serve card: primary CTA
 * "Create an account" → ${CLOUD_URL}/signup plus "Log in" →
 * ${CLOUD_URL}/login. This leaf pins those hrefs and rejects any
 * waitlist-era href, so the hero CTA regressing fails this named leaf (C6).
 *
 * Run with: yarn workspace @hitly/web test
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CLOUD_URL } from '@/lib/cloud'
import { HomeHero } from './home-hero'

// HeroChat (rendered inside HomeHero) and its @hitly/ui consumers compile
// outside this app's tsconfig under tsx, with the classic JSX runtime.
Object.assign(globalThis, { React })

test('home hero primary CTA links to Cloud signup and never to the waitlist (#283 C6)', () => {
  const markup = renderToStaticMarkup(React.createElement(HomeHero))
  assert.ok(markup.includes(`href="${CLOUD_URL}/signup"`), 'missing Cloud sign-up CTA')
  assert.ok(markup.includes(`href="${CLOUD_URL}/login"`), 'missing Cloud log-in CTA')
  assert.ok(!/#waitlist/i.test(markup), 'waitlist anchor must be gone')
  for (const href of [...markup.matchAll(/href="([^"]*)"/g)].map((match) => match[1])) {
    assert.ok(!/waitlist/i.test(href), `waitlist-era href must be gone: ${href}`)
  }
})

// Issue #266: the home page must show a real product screenshot, not only
// the chat mock. Pin the src, a descriptive alt, the intrinsic size, and
// that the committed PNG under apps/web/public is a real large image.
test('home hero shows the real product inbox screenshot (#266)', () => {
  const markup = renderToStaticMarkup(React.createElement(HomeHero))
  const img = /<img[^>]*src="\/marketing\/product-inbox\.png"[^>]*>/.exec(markup)
  assert.ok(img, 'hero must render the product screenshot')
  assert.match(img[0], /alt="[^"]{20,}"/, 'screenshot needs a descriptive alt')
  assert.match(img[0], /width="2560"/)
  assert.match(img[0], /height="1600"/)

  const here = dirname(fileURLToPath(import.meta.url))
  const buffer = readFileSync(join(here, '..', '..', 'public', 'marketing', 'product-inbox.png'))
  assert.deepEqual(
    [...buffer.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    'product screenshot must be a PNG',
  )
  assert.ok(
    buffer.readUInt32BE(16) >= 1200 && buffer.readUInt32BE(20) >= 630,
    'product screenshot must be large enough for a credible preview',
  )
})
