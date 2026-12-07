import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

await import('./test/preload.mjs')

import type { MetadataRoute } from 'next'

type SitemapEntry = MetadataRoute.Sitemap[number]

const {
  buildRobots,
  buildSitemap,
  MARKETING_ROUTES,
  DISALLOWED_ROUTES,
  MARKETING_IMAGE,
  absoluteUrl,
  docsPaths,
  marketingMeta,
  docPageMeta,
  socialPreview,
} = await import('@/lib/site')
const robotsRoute = (await import('@/app/robots.ts')).default
const sitemapRoute = (await import('@/app/sitemap.ts')).default

const BANNED = [/cloud-test\.hitly\.net/, /\b10\.\d+\.\d+\.\d+\b/, /\b192\.168\.\d+\.\d+\b/, /\b172\.(1[6-9]|2\d|3[01])\.\d+\.\d+\b/]

// Hard-coded expectation: every entry must be present in robots.txt, so
// dropping or narrowing any single DISALLOWED_ROUTES entry fails the suite.
// Keep this list and DISALLOWED_ROUTES in lockstep (pinned below).
const EXPECTED_DISALLOWED = [
  '/api/',
  '/cloud',
  '/inbox',
  '/projects',
  '/settings',
  '/connections',
  '/audit',
  '/invite',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/verify-email-change',
]

test('robots allows public pages, disallows app/auth/API paths and names the sitemap', () => {
  const robots = robotsRoute()
  assert.deepEqual(robots, buildRobots())
  const rule = Array.isArray(robots.rules) ? robots.rules[0] : robots.rules
  assert.equal(rule.userAgent, '*')
  assert.equal(rule.allow, '/')
  const disallow = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow ?? '']
  for (const privatePath of EXPECTED_DISALLOWED) {
    assert.ok(disallow.includes(privatePath), `robots must disallow ${privatePath}`)
  }
  assert.deepEqual(
    [...disallow].sort(),
    [...EXPECTED_DISALLOWED].sort(),
    'robots disallow list must be exactly the pinned set',
  )
  assert.deepEqual(
    [...DISALLOWED_ROUTES].sort(),
    [...EXPECTED_DISALLOWED].sort(),
    'DISALLOWED_ROUTES must stay in lockstep with the pinned expectation',
  )
  for (const publicPath of ['/', '/pricing', '/privacy', '/terms', '/docs', '/integrations', '/support']) {
    assert.ok(!disallow.includes(publicPath), `robots must not disallow public ${publicPath}`)
  }
  assert.equal(robots.sitemap, 'https://hitly.net/sitemap.xml')
})

test('sitemap route is generated and uses absolute https://hitly.net URLs', () => {
  const entries = sitemapRoute()
  assert.deepEqual(entries, buildSitemap())
  assert.ok(entries.length > 10, `expected docs + marketing entries, got ${entries.length}`)
  for (const entry of entries) {
    assert.match(entry.url, /^https:\/\/hitly\.net(\/[^/]+)*$/)
    assert.ok(!entry.url.endsWith('/'), `no trailing slash: ${entry.url}`)
  }
})

test('sitemap covers every marketing route and every fumadocs page', () => {
  const urls = new Set(buildSitemap().map((entry: SitemapEntry) => entry.url))
  // Issue #318: app-directory listings (ChatGPT, Claude) require a public
  // support page, so /support must stay a marketing route and in the sitemap.
  assert.ok((MARKETING_ROUTES as readonly string[]).includes('/support'), '/support must be a marketing route')
  assert.ok(urls.has(absoluteUrl('/support')), 'sitemap must include /support')
  for (const path of MARKETING_ROUTES) assert.ok(urls.has(absoluteUrl(path)), path)
  for (const path of docsPaths()) assert.ok(urls.has(absoluteUrl(path)), path)
})

test('sitemap is generated from the docs source (would include /docs/mcp once it lands)', () => {
  const paths = docsPaths()
  // Sanity: the generator sees all docs pages currently on main...
  assert.ok(paths.includes('/docs/api'))
  assert.ok(paths.includes('/docs/self-host'))
  assert.ok(paths.includes('/integrations/mastra'))
  // ...and /docs/mcp arrives via content/docs/mcp.mdx + meta.json (PR #131)
  // without any change to the sitemap generator.
  if (paths.includes('/docs/mcp')) {
    assert.ok(new Set(buildSitemap().map((e: SitemapEntry) => e.url)).has('https://hitly.net/docs/mcp'))
  }
})

test('sitemap exposes no internal hosts or private IPs', () => {
  const body = JSON.stringify(buildSitemap())
  for (const pattern of BANNED) assert.ok(!pattern.test(body), `forbidden match: ${pattern}`)
})

test('sitemap excludes private, cloud and app paths', () => {
  const urls = new Set(buildSitemap().map((entry: SitemapEntry) => entry.url))
  for (const privatePath of [
    '/cloud',
    '/api/search',
    '/inbox',
    '/login',
    '/signup',
    '/settings',
    '/projects',
    '/forgot-password',
    '/reset-password',
    '/verify-email',
    '/verify-email-change',
  ]) {
    assert.ok(!urls.has(absoluteUrl(privatePath)), `sitemap must exclude ${privatePath}`)
  }
})

test('sitemap includes every docs and integrations page from source', () => {
  const urls = new Set(buildSitemap().map((entry: SitemapEntry) => entry.url))
  for (const path of docsPaths()) {
    assert.ok(urls.has(absoluteUrl(path)), `sitemap missing docs page ${path}`)
  }
})

// --- sitemap exclusions (soft S1) -----------------------------------------
// The generator builds from MARKETING_ROUTES + docs sources; nothing ever
// asserted that the APP surface stays out. These pins kill the "add /cloud
// (or an app route) to the list" mutant.
test('sitemap excludes app, auth and the noindexed /cloud surface', () => {
  const urls = new Set(buildSitemap().map((entry: SitemapEntry) => entry.url))
  for (const path of ['/cloud', '/api', '/api/v1/approvals', '/inbox', '/audit', '/login', '/signup', '/settings']) {
    assert.ok(!urls.has(absoluteUrl(path)), `must not be in the sitemap: ${path}`)
  }
  for (const route of MARKETING_ROUTES as readonly string[]) {
    assert.notEqual(route, '/cloud')
    assert.ok(!route.startsWith('/api'), `app route leaked into MARKETING_ROUTES: ${route}`)
    assert.ok(!route.startsWith('/inbox'), `app route leaked into MARKETING_ROUTES: ${route}`)
    assert.ok(!route.startsWith('/audit'), `app route leaked into MARKETING_ROUTES: ${route}`)
  }
})

// --- per-page twitter titles + bare-brand docs index (softs S3 + S4) ------
test('marketing and docs pages carry per-page twitter:title', () => {
  const pricing = marketingMeta({ title: 'Pricing', description: 'd', path: '/pricing' })
  assert.equal(pricing.twitter?.card, 'summary_large_image')
  assert.equal(pricing.twitter?.title, 'Pricing — HITLy')
  const guide = docPageMeta({ url: '/docs/self-host', data: { title: 'Self-host', description: 'd' } })
  assert.equal(guide.twitter?.title, 'Self-host — HITLy')
  // A page whose title is already 'HITLy' (the /docs index) must not be
  // branded twice by the layout template.
  const docsIndex = docPageMeta({ url: '/docs', data: { title: 'HITLy', description: 'd' } })
  assert.deepEqual(docsIndex.title, { absolute: 'HITLy' })
  assert.equal(docsIndex.openGraph?.title, 'HITLy')
  assert.equal(docsIndex.twitter?.title, 'HITLy')
})

// --- absoluteUrl normalisation + canonical/og:url (issue #272) -------------
// /legal's canonical and og:url rendered as https://hitly.netlegal (no slash)
// because marketingMeta passed `path: 'legal'` and absoluteUrl joined origin
// and path directly. Pin the joiner and the page output so it can't recur.
const ONE_SLASH = /^https:\/\/hitly\.net(\/[^/]+)*$/

test('absoluteUrl joins host and path with exactly one slash (#272)', () => {
  for (const bare of ['legal', '/legal', 'legal/', '/legal/', '//legal']) {
    assert.equal(
      absoluteUrl(bare),
      'https://hitly.net/legal',
      `every form of the path collapses to one slash: ${JSON.stringify(bare)}`,
    )
  }
  assert.equal(absoluteUrl('/'), 'https://hitly.net')
  assert.equal(absoluteUrl(''), 'https://hitly.net')
  assert.equal(absoluteUrl('/docs/api'), 'https://hitly.net/docs/api')
})

test('marketing pages pin canonical and og:url to https://hitly.net/<path> (#272)', () => {
  for (const path of ['/legal', '/pricing', '/terms', '/privacy', '/blog']) {
    const meta = marketingMeta({ title: 'T', description: 'd', path })
    const expected = `https://hitly.net${path}`
    assert.equal(String(meta.alternates?.canonical), expected)
    assert.equal(String(meta.openGraph?.url), expected)
    assert.match(String(meta.alternates?.canonical), ONE_SLASH)
    assert.match(String(meta.openGraph?.url), ONE_SLASH)
  }
  // Regression pin: the #272 footgun (a bare path with no leading slash) still
  // renders correctly, because absoluteUrl normalises it.
  const bare = marketingMeta({ title: 'Legal notice', description: 'd', path: 'legal' })
  assert.equal(String(bare.alternates?.canonical), 'https://hitly.net/legal')
  assert.equal(String(bare.openGraph?.url), 'https://hitly.net/legal')
})

// page.tsx modules can't be imported under the test runner (fumadocs
// top-level await), so pin their marketingMeta `path:` literal by source,
// mirroring components/marketing/legal.test.tsx.
test('GA marketing pages pass a leading-slash path in MARKETING_ROUTES (#272)', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  for (const name of ['legal', 'subprocessors', 'dpa', 'aup', 'account-deletion']) {
    const src = readFileSync(join(here, '..', 'app', name, 'page.tsx'), 'utf8')
    const match = src.match(/path:\s*'([^']*)'/)
    assert.ok(match, `${name}/page.tsx must pass a path to marketingMeta`)
    const path = match[1]
    assert.match(path, /^\/[a-z-]+$/, `${name} path must start with a single '/': ${path}`)
    assert.ok(
      (MARKETING_ROUTES as readonly string[]).includes(path),
      `${name} path ${path} must be a MARKETING_ROUTES entry`,
    )
  }
})

// --- social preview images (issue #266) ------------------------------------
// Every public surface must hand crawlers a real product image: the root
// layout, marketingMeta and docPageMeta (blogPostMeta is pinned in
// blog.test.mts) all share socialPreview, and the asset must actually be
// published under apps/web/public at the pinned size.
function readPngDimensions(file: string): { width: number; height: number } {
  const buffer = readFileSync(file) // throws if the asset is missing
  assert.deepEqual(
    [...buffer.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    `${file} must be a PNG`,
  )
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

test('social preview is a large-image card with one absolute product URL (#266)', () => {
  assert.equal(socialPreview.card, 'summary_large_image')
  const [image] = socialPreview.images
  assert.equal(socialPreview.images.length, 1)
  assert.equal(image.url, 'https://hitly.net/marketing/og-default.png')
  assert.ok(image.alt.length > 10, 'og:image needs a descriptive alt')
})

test('marketing and docs metadata attach the shared social preview (#266)', () => {
  const metas = [
    marketingMeta({ title: 'Pricing', description: 'd', path: '/pricing' }),
    marketingMeta({ description: 'd', path: '/' }),
    docPageMeta({ url: '/docs/self-host', data: { title: 'Self-host', description: 'd' } }),
    docPageMeta({ url: '/integrations/mastra', data: { title: 'Mastra', description: 'd' } }),
  ]
  for (const meta of metas) {
    assert.deepEqual(meta.openGraph?.images, socialPreview.images)
    assert.deepEqual(meta.twitter?.images, socialPreview.images)
    assert.equal(meta.twitter?.card, 'summary_large_image')
  }
})

test('the published social preview exists and matches its pinned size (#266)', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const file = join(here, '..', 'public', MARKETING_IMAGE.path)
  const actual = readPngDimensions(file)
  assert.deepEqual(
    actual,
    { width: MARKETING_IMAGE.width, height: MARKETING_IMAGE.height },
    'pinned MARKETING_IMAGE size must match the real pixels',
  )
  assert.ok(
    actual.width >= 1200 && actual.height >= 630,
    'must clear the 1200×630 minimum for large link cards',
  )
})

test('the root layout renders the shared social preview, never the small card (#266)', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const layout = readFileSync(join(here, '..', 'app', 'layout.tsx'), 'utf8')
  assert.match(layout, /images:\s*socialPreview\.images/)
  assert.match(layout, /card:\s*socialPreview\.card/)
  assert.doesNotMatch(layout, /card:\s*'summary'/, "layout must not regress to card: 'summary'")
})

test('the web test script runs the support page tests (#318)', () => {
  // Pinned from a file the node-test glob always runs: a pin living inside
  // components/marketing/support.test.tsx cannot protect itself, because
  // deleting that file deletes its own pin.
  const here = dirname(fileURLToPath(import.meta.url))
  const { scripts } = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'))
  assert.match(scripts.test, /components\/marketing\/support\.test\.tsx/, 'test script runs the support page tests')
})
