import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

await import('./test/preload.mjs')

const { docsPaths, MARKETING_ROUTES, AGENT_ROUTES, blogPaths } = await import('@/lib/site')
const { LEGAL_PAGE_PATHS } = await import('@/lib/legal')

const contentRoot = fileURLToPath(new URL('../content', import.meta.url))

function contentFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) out.push(...contentFiles(path))
    else if (/\.(mdx?|md)$/.test(entry)) out.push(path)
  }
  return out
}

/** `/docs/self-host#rate-limiting` → `/docs/self-host`. */
function pathOf(href: string): string {
  return href.split('#')[0].split('?')[0].replace(/\/$/, '') || '/'
}

const KNOWN = new Set<string>([
  ...docsPaths(),
  ...(MARKETING_ROUTES as readonly string[]),
  ...(AGENT_ROUTES as readonly string[]),
  ...LEGAL_PAGE_PATHS,
  ...blogPaths(),
])

const INTERNAL_LINK = /\[[^\]]*\]\((\/[^)\s]*)\)/g

// Docs pages are served under /docs (and integrations under /integrations) by
// the fumadocs loader, so a link written `](/mobile)` 404s even though the page
// exists. Every internal link in published content must resolve to a real route.
test('every internal link in docs and integrations content resolves to a real route', () => {
  const broken: string[] = []
  for (const file of contentFiles(contentRoot)) {
    const rel = relative(contentRoot, file).split(sep).join('/')
    const body = readFileSync(file, 'utf8')
    for (const [, href] of body.matchAll(INTERNAL_LINK)) {
      const path = pathOf(href)
      if (!KNOWN.has(path)) broken.push(`${rel}: ](${href})`)
    }
  }
  assert.deepEqual(broken, [])
})

// The four links that shipped without the /docs prefix (and one that was
// already broken on main). Pinned individually so a fix that fixes three of the
// four still fails here.
test('the pages that once linked without the /docs prefix link correctly', () => {
  const expectations: Array<[string, string]> = [
    ['docs/releases.mdx', '[Self-host](/docs/self-host)'],
    ['docs/releases.mdx', '[Mobile](/docs/mobile)'],
    ['docs/mobile.mdx', '[Releases and versioning](/docs/releases)'],
    ['docs/api.mdx', '[Self-host → Rate limiting](/docs/self-host#rate-limiting)'],
    // Issue #318: the docs index must keep its pointer to the public support page.
    ['docs/index.mdx', '[Support](/support)'],
  ]
  const missing: string[] = []
  for (const [rel, link] of expectations) {
    if (!readFileSync(join(contentRoot, rel), 'utf8').includes(link)) missing.push(`${rel} lost ${link}`)
  }
  assert.deepEqual(missing, [])
})
