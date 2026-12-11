import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

await import('./test/preload.mjs')

const { GET: agentsMd } = await import('@/app/agents.md/route.ts')
const { GET: agentsTxt } = await import('@/app/agents.txt/route.ts')
const { buildSitemap, AGENT_ROUTES, SITE_URL } = await import('@/lib/site')
const { assertStaffAreaAbsent } = await import('@/lib/docs-hygiene')

const TOOL_NAMES = ['request_approval', 'ask_user', 'get_decision', 'list_pending', 'cancel']

const BANNED = [
  /cloud-test\.hitly\.net/,
  /\b10\.\d+\.\d+\.\d+\b/,
  /\b192\.168\.\d+\.\d+\b/,
  /\b172\.(1[6-9]|2\d|3[01])\.\d+\.\d+\b/,
  /localhost/,
  /127\.0\.0\.1/,
  /\.internal\b/,
  /\.local\b/,
]

/** Hosts the guide may link to besides hitly.net itself. */
const ALLOWED_EXTERNAL = [
  { hostname: 'github.com', test: (url: URL) => url.pathname.startsWith('/hitly-net/') },
  {
    hostname: 'cloud.hitly.net',
    test: (url: URL) => url.pathname === '/' || url.pathname === '/signup' || url.pathname.startsWith('/.well-known/'),
  },
  { hostname: 'mcp.hitly.net', test: (url: URL) => url.pathname === '/mcp' || url.pathname.startsWith('/.well-known/') },
]

async function bodyOf(response: Response) {
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type') ?? '', /^text\/markdown/)
  return response.text()
}

/** Markdown links outside fenced code blocks (examples carry illustrative URLs). */
function markdownLinks(body: string): URL[] {
  const prose = body.replace(/^```[\s\S]*?^```/gm, '')
  return [...prose.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => new URL(m[1]))
}

test('GET /agents.md returns the agent guide with MCP details', async () => {
  const body = await bodyOf(agentsMd())
  assert.match(body, /^# HITLy — guide for AI agents/m)
  assert.match(body, /https:\/\/mcp\.hitly\.net\/mcp/)
  assert.match(body, /Authorization: Bearer <project API key>/)
  for (const tool of TOOL_NAMES) {
    assert.match(body, new RegExp(`\`?${tool}\`?`), `missing tool: ${tool}`)
  }
  assert.match(body, /no decide tool/i)
  assert.match(body, /https:\/\/hitly\.net\/docs\/mcp/)
  assert.match(body, /https:\/\/hitly\.net\/llms\.txt/)
  assert.match(body, /https:\/\/hitly\.net\/llms-full\.txt/)
})

test('GET /agents.txt is the same content as /agents.md', async () => {
  const md = await bodyOf(agentsMd())
  const txt = await bodyOf(agentsTxt())
  assert.equal(txt, md)
})

test('the AGENTS.md spelling is rewritten onto the guide route', async () => {
  // Next matches paths case-sensitively and a case-variant route folder would
  // collide with app/agents.md on case-insensitive filesystems, so the
  // convention spelling has to come from a next.config rewrite.
  const config = readFileSync(new URL('../next.config.mjs', import.meta.url), 'utf-8')
  assert.match(config, /source:\s*'\/AGENTS\.md',\s*destination:\s*'\/agents\.md'/, 'missing /AGENTS.md rewrite')
  assert.match(config, /source:\s*'\/AGENTS\.txt',\s*destination:\s*'\/agents\.txt'/, 'missing /AGENTS.txt rewrite')
  assert.match(config, /rewrites:\s*async\s*\(\)\s*=>\s*WEB_REWRITES/, 'WEB_REWRITES must be wired into the Next config')
})

test('agents guide exposes no internal hosts or private IPs', async () => {
  const body = await bodyOf(agentsMd())
  for (const pattern of BANNED) assert.ok(!pattern.test(body), `forbidden match: ${pattern}`)
})

test('agents guide exposes nothing about the staff-only area', async () => {
  const body = await bodyOf(agentsMd())
  assertStaffAreaAbsent(body, 'agents guide')
})

test('agents guide links to llms.txt, the sitemap and the docs', async () => {
  const body = await bodyOf(agentsMd())
  assert.match(body, /https:\/\/hitly\.net\/llms\.txt/, 'missing llms.txt link')
  assert.match(body, /https:\/\/hitly\.net\/sitemap\.xml/, 'missing sitemap link')
  assert.match(body, /https:\/\/hitly\.net\/docs\/mcp/, 'missing docs/mcp link')
  assert.match(body, /https:\/\/hitly\.net\/docs/, 'missing docs link')
})

test('every link in the agents guide is a public hitly.net page or an allowlisted host', async () => {
  const body = await bodyOf(agentsMd())
  const known = new Set([
    ...buildSitemap().map((entry) => new URL(entry.url).pathname),
    ...AGENT_ROUTES,
  ])
  const links = markdownLinks(body)
  assert.ok(links.length > 10, `expected the guide to carry links, found ${links.length}`)
  for (const url of links) {
    if (url.hostname === 'hitly.net' || url.hostname === 'www.hitly.net') {
      assert.equal(url.origin, SITE_URL, `off-site hitly.net link: ${url}`)
      assert.ok(known.has(url.pathname), `link to a page that is not in the sitemap: ${url}`)
      continue
    }
    const allowed = ALLOWED_EXTERNAL.find((host) => host.hostname === url.hostname && host.test(url))
    assert.ok(allowed, `link to a host outside the allowlist: ${url}`)
  }
})

test('agents guide describes HITLy in one paragraph up front', async () => {
  const body = await bodyOf(agentsMd())
  const intro = body.split('\n## ')[0].split('\n').filter((line) => line && !line.startsWith('#')).join(' ')
  assert.match(intro, /human-in-the-loop/, 'intro must say what HITLy is for')
  assert.match(intro, /Apache-2\.0/, 'intro must state the licence')
  assert.match(intro, /no decide tool/, 'intro must state that agents cannot decide')
  assert.ok(intro.length > 300, 'intro should be a paragraph, not a stub')
})

test('agents guide documents MCP connect with OAuth, scope and the Grok Bot client', async () => {
  const body = await bodyOf(agentsMd())
  assert.match(body, /oauth-protected-resource/, 'missing protected-resource metadata')
  assert.match(body, /oauth-authorization-server/, 'missing authorization-server metadata')
  assert.match(body, /https:\/\/cloud\.hitly\.net/, 'OAuth must name the authorization server')
  assert.match(body, /hitly\.mcp/, 'missing the hitly.mcp scope')
  assert.match(body, /PKCE/, 'OAuth must be described as PKCE')
  assert.match(body, /client ID `grok-bot`/, 'missing the Grok Bot client ID')
  // Dynamic client registration is live, so the guide must document self-registration
  // and its consent-screen flag, not defer DCR to the future.
  assert.match(body, /pre-registered/, 'OAuth must mention pre-registered clients')
  assert.match(body, /dynamic\s+client\s+registration/i, 'must document DCR as available')
  assert.match(body, /registration_endpoint|api\/v1\/oauth\/register/, 'must name the registration endpoint')
  assert.match(body, /no secret/, 'DCR must be described as secretless public-client registration')
  assert.match(body, /rate.?limit/i, 'DCR must be described as rate-limited')
  assert.match(body, /unverified/, 'must warn self-registered clients show as unverified on consent')
  assert.doesNotMatch(body, /is coming/, 'must not describe DCR as forthcoming')
})

test('agents guide documents HTTP connect with key, ingest, and callback or poll', async () => {
  const body = await bodyOf(agentsMd())
  assert.match(body, /POST https:\/\/cloud\.hitly\.net\/api\/v1\/approvals/, 'missing the ingest POST')
  assert.match(body, /Idempotency-Key/, 'missing the idempotency header')
  assert.match(body, /resumeUrl/, 'missing the HTTP resumeUrl')
  assert.match(body, /callback_url/, 'missing the MCP callback_url')
  assert.match(body, /never calls you back/, 'must state that no callback URL means no callback')
  assert.match(body, /GET \/api\/v1\/approvals\/<id>/, 'missing the poll endpoint')
})

test('every MCP tool has a short example in the agents guide', async () => {
  const body = await bodyOf(agentsMd())
  const sections = body.split('\n### ').slice(1)
  for (const tool of TOOL_NAMES) {
    const section = sections.find((chunk) => chunk.startsWith(`\`${tool}\``))
    assert.ok(section, `missing tool section for ${tool}`)
    assert.match(section!, /```json[\s\S]*```/, `missing an example payload for ${tool}`)
  }
})

test('agents guide tool list matches the MCP server TOOL_NAMES', async () => {
  // Snapshot tripwire against the real server surface: apps/mcp/src/tools.test.ts
  // pins listTools() to TOOL_NAMES, and this pins the guide to the same list.
  const tools = readFileSync(new URL('../../mcp/src/tools.ts', import.meta.url), 'utf-8')
  const declaration = tools.match(/export const TOOL_NAMES = \[([^\]]*)\]/)
  assert.ok(declaration, 'could not read TOOL_NAMES from apps/mcp/src/tools.ts')
  const serverTools = [...declaration![1].matchAll(/'([^']+)'/g)].map((m) => m[1])
  assert.deepEqual(serverTools, TOOL_NAMES, 'apps/mcp TOOL_NAMES drifted from this test list')

  const body = await bodyOf(agentsMd())
  for (const tool of serverTools) {
    assert.ok(body.includes(`### \`${tool}\``), `guide has no section for ${tool}`)
  }
  const guideTools = [...body.matchAll(/^### `([a-z_]+)`/gm)].map((m) => m[1])
  assert.deepEqual([...guideTools].sort(), [...serverTools].sort(), 'guide tool sections must be exactly the server tools')
})

test('agents guide lists only shipped integrations and installs adapters from npm', async () => {
  const body = await bodyOf(agentsMd())
  assert.match(body, /npm install @hitly\/plugin-mastra/, 'guide must give the npm install command for the adapters')
  assert.doesNotMatch(
    body,
    /do not run `npm install|not yet on npm|not published to npm/i,
    'guide must not tell agents that @hitly packages are missing from npm',
  )
  for (const name of ['Mastra', 'Mastra Factory', 'Hermes', 'Grok Bot', 'HTTP', 'n8n', 'LangGraph', 'Temporal']) {
    assert.match(body, new RegExp(`^\\| ${name}[^|]*\\| \\[docs\\]\\(${SITE_URL}/integrations/`, 'm'), `missing integration row: ${name}`)
  }
  assert.match(
    body,
    /\| HTTP[^|]*\| \[docs\]\(.*\) \| \[packages\/plugin-http\]\(https:\/\/github\.com\/hitly-net\/hitly\/tree\/main\/packages\/plugin-http\) \|/,
    'HTTP must be listed with its packages/plugin-http source',
  )
})

test('the agents guide integrations table is well formed', async () => {
  const body = await bodyOf(agentsMd())
  const rows = body.split('\n').filter((line) => line.startsWith('| '))
  assert.ok(rows.length >= 10, `expected a header, a separator and eight rows, found ${rows.length}`)
  for (const row of rows) {
    assert.match(row, /^\|[^|]+\|[^|]+\|[^|]+\|$/, `row does not have the three table columns: ${row}`)
  }
  assert.deepEqual(rows[0], '| Integration | Docs | Source |', 'unexpected table header')
})

test('agents guide states the rules an agent must follow', async () => {
  const body = await bodyOf(agentsMd())
  assert.match(body, /One decision per request/, 'missing the one-decision rule')
  assert.match(body, /idempotency key/i, 'missing the idempotency rule')
  assert.match(body, /Never invent an approval/, 'missing the never-invent rule')
  assert.match(body, /Respect the decision/, 'missing the respect-the-decision rule')
})

test('the Grok Bot walkthrough carries the same connect facts as the agents guide', async () => {
  const page = readFileSync(new URL('../content/integrations/grok-bot.mdx', import.meta.url), 'utf-8')
  assert.match(page, /https:\/\/mcp\.hitly\.net\/mcp/, 'missing the MCP endpoint')
  assert.match(page, /client ID `grok-bot`/, 'missing the client ID to connect with')
  assert.match(page, /`hitly\.mcp`/, 'missing the scope the connector asks for')
  assert.match(page, /pre-registered/, 'must say no client registration is needed')
})
