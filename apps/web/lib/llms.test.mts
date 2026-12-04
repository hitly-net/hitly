import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

await import('./test/preload.mjs')

const { GET: llmsTxt } = await import('@/app/llms.txt/route.ts')
const { GET: llmsFullTxt } = await import('@/app/llms-full.txt/route.ts')
const { source, integrationsSource } = await import('@/lib/source')
const { assertStaffAreaAbsent } = await import('@/lib/docs-hygiene')

const BANNED = [/cloud-test\.hitly\.net/, /\b10\.\d+\.\d+\.\d+\b/, /\b192\.168\.\d+\.\d+\b/, /\b172\.(1[6-9]|2\d|3[01])\.\d+\.\d+\b/]
// Current-status self-labels must not return to what agents read. The repo-wide
// `yarn check:release` guard covers the same wording in the sources; this pins
// the rendered output, where a stale sentence can reappear without any source
// file under content/ changing.
const BANNED_STATUS = [/\balphan?\b/i, /\bbeta\b/i]
const STATUS_ALLOWLIST = [/alpha[- ]?(free|channel|bounds|blend|opacity|matte)/i, /no alpha/i, /['"]beta['"]/i]

async function bodyOf(responsePromise: Response | Promise<Response>) {
  const response = await responsePromise
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /^text\/markdown/)
  return response.text()
}

test('GET /llms.txt indexes every docs and integrations page from source', async () => {
  const body = await bodyOf(llmsTxt())
  assert.match(body, /^# HITLy/m)
  for (const page of [...source.getPages(), ...integrationsSource.getPages()]) {
    const url = `https://hitly.net${page.url.replace(/\/$/, '')}`
    assert.ok(body.includes(url), `llms.txt missing ${url}`)
  }
})

test('GET /llms-full.txt contains the full text of every docs page', async () => {
  const body = await bodyOf(llmsFullTxt())
  for (const page of [...source.getPages(), ...integrationsSource.getPages()]) {
    const header = `# ${page.data.title} (https://hitly.net${page.url.replace(/\/$/, '')})`
    assert.ok(body.includes(header), `llms-full.txt missing section for ${page.url}`)
  }
})

test('llms entries are generated, so /docs/mcp appears once its MDX lands (PR #131)', async () => {
  // The index and full text are built from the fumadocs source at request
  // time; nothing hardcodes the page list. When content/docs/mcp.mdx (with
  // its meta.json entry) merges, both files pick it up automatically.
  const hasMcpPage = source.getPages().some((page: { url: string }) => page.url.replace(/\/$/, '') === '/docs/mcp')
  const index = await bodyOf(llmsTxt())
  if (hasMcpPage) {
    assert.ok(index.includes('https://hitly.net/docs/mcp'))
  } else {
    // Guard the generator contract instead: a page currently absent from
    // source must be absent from the index (proves it is source-driven).
    assert.ok(!index.includes('https://hitly.net/docs/mcp'))
    assert.ok(index.includes('https://hitly.net/docs/api'))
  }
})

test('llms output exposes no internal hosts or private IPs', async () => {
  const bodies = [await bodyOf(llmsTxt()), await bodyOf(llmsFullTxt())]
  for (const body of bodies) {
    for (const pattern of BANNED) assert.ok(!pattern.test(body), `forbidden match: ${pattern}`)
  }
})

test('llms output exposes nothing about the staff-only area', async () => {
  const bodies = [await bodyOf(llmsTxt()), await bodyOf(llmsFullTxt())]
  for (const body of bodies) assertStaffAreaAbsent(body, 'llms output')
  // The index is source-driven, so a staff page would have to be absent from
  // the docs source itself — assert that, not just the rendering.
  for (const page of [...source.getPages(), ...integrationsSource.getPages()]) {
    assert.ok(!/^\/admin(\/|$)/.test(page.url), `docs source exposes ${page.url}`)
  }
})

test('llms output does not label HITLy alpha or beta', async () => {
  for (const body of [await bodyOf(llmsTxt()), await bodyOf(llmsFullTxt())]) {
    const offenders = body
      .split('\n')
      .map((line) => STATUS_ALLOWLIST.reduce((text, pattern) => text.replace(pattern, ''), line))
      .filter((line) => BANNED_STATUS.some((pattern) => pattern.test(line)))
    assert.deepEqual(offenders, [], `status label in llms output: ${offenders.slice(0, 3).join(' | ')}`)
  }
})

test('llms.txt points agents at the canonical AGENTS.md guide, MCP docs and the sitemap', async () => {
  const body = await bodyOf(llmsTxt())
  assert.ok(body.includes('https://hitly.net/AGENTS.md'), 'llms.txt missing the /AGENTS.md guide link')
  assert.match(
    body,
    /^- \[MCP server docs\]\(https:\/\/hitly\.net\/docs\/mcp\)/m,
    'llms.txt must carry its own /docs/mcp entry',
  )
  assert.ok(body.includes('https://hitly.net/sitemap.xml'), 'llms.txt missing sitemap link')
})

test('every docs and integrations page exposes processed markdown', async () => {
  // Contract pin for /llms-full.txt: it is assembled from
  // page.data.getText('processed'), which THROWS unless
  // postprocess.includeProcessedMarkdown is enabled in source.config.ts.
  // fumadocs-mdx 14.x can also degrade silently (its node test loader
  // rewrites the shared compiled config per worker; see PR "fix: llms.txt
  // build on main"), so assert the processed text for every page directly
  // instead of only through the route bodies.
  const pages = [...source.getPages(), ...integrationsSource.getPages()]
  assert.ok(pages.length > 0, 'expected at least one docs or integrations page')
  for (const page of pages) {
    const processed = await page.data.getText('processed')
    assert.equal(typeof processed, 'string', `processed markdown missing for ${page.url}`)
    assert.ok(processed.trim().length > 0, `processed markdown empty for ${page.url}`)
  }
})

test('llms.txt pins the HITLy™ Cloud sign-up link (#283 C7)', async () => {
  // #265 took HITLy™ Cloud to self-serve GA; the published index must keep
  // advertising the sign-up page. Literal URL on purpose: this output is the
  // externally published artifact.
  const body = await bodyOf(llmsTxt())
  assert.ok(
    body.includes('[HITLy™ Cloud sign-up](https://cloud.hitly.net/signup)'),
    'llms.txt must carry the Cloud sign-up link',
  )
})

test('llms.txt pins the "Cloud sign-up is open" line (#283 C8)', async () => {
  const body = await bodyOf(llmsTxt())
  assert.ok(
    body.includes('Cloud sign-up is open at https://cloud.hitly.net/signup; self-host is available now.'),
    'llms.txt must state that Cloud sign-up is open',
  )
})

test('llms output never mentions the waitlist (#283)', async () => {
  // The waitlist funnel was removed in #265; llms.txt/llms-full.txt are
  // built from content/docs + content/integrations only, which carry no
  // waitlist copy (the operator early-access form wording lives in
  // content/legal/*, outside these sources).
  const bodies = [await bodyOf(llmsTxt()), await bodyOf(llmsFullTxt())]
  for (const body of bodies) {
    assert.ok(!/waitlist/i.test(body), 'llms output must not mention the waitlist')
  }
})

test('source.config.ts keeps processed markdown wired into both collections', () => {
  // Static tripwire: the runtime pin above can only fail once a page is
  // requested; this one pins the config itself (flag + wiring) against
  // drive-by edits to source.config.ts.
  const config = readFileSync(new URL('../source.config.ts', import.meta.url), 'utf-8')
  assert.match(config, /includeProcessedMarkdown:\s*true/)
  assert.match(config, /docs:\s*processedMarkdown/, 'processedMarkdown must be wired into every defineDocs collection')
})
