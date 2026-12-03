#!/usr/bin/env node
/**
 * Renders the agent-facing guides from a running @hitly/web and checks that
 * their links resolve. Run after `yarn workspace @hitly/web start`:
 *
 *   node scripts/check-agent-guide.mjs --base-url=http://127.0.0.1:3000
 *
 * Checks, per file:
 * - `GET` answers 200 with a `text/markdown` content type (the issue's
 *   "renders as plain Markdown, not an HTML shell" requirement) — /AGENTS.md
 *   and /agents.md must be byte-identical, proving the case-insensitive
 *   rewrite serves the same handler;
 * - no private hosts, internal IPs or test environments anywhere in the body;
 * - every markdown link outside a fenced example is either a hitly.net page
 *   that answers 200 on this server, or an https URL on the small public
 *   allowlist (github.com/hitly-net/*, the HITLy Cloud site, the MCP endpoint).
 *
 * /llms-full.txt is the whole docs corpus: it renders and stays free of
 * private hosts, but its inline links belong to whatever each page documents,
 * so they carry no allowlist here.
 *
 * Exit code is non-zero with a list of failures. --skip-external checks only
 * what the local server can answer (for offline runs).
 */

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const found = args.find((a) => a.startsWith(`--${name}=`))
  return found ? found.slice(name.length + 3) : fallback
}
const flag = (name) => args.includes(`--${name}`)

const BASE_URL = arg('base-url', 'http://127.0.0.1:3000').replace(/\/$/, '')
const SKIP_EXTERNAL = flag('skip-external')

const STRICT = ['/AGENTS.md', '/agents.md', '/agents.txt', '/llms.txt']
const RENDER_ONLY = ['/llms-full.txt']

// Private/test infrastructure must never appear in the agent guides. The docs
// corpus keeps the repo's existing (narrower) list, because self-hosting pages
// legitimately document loopback endpoints.
const BANNED_TEST_ENV = [
  /cloud-test\.hitly\.net/,
  /\b10\.\d+\.\d+\.\d+\b/,
  /\b192\.168\.\d+\.\d+\b/,
  /\b172\.(1[6-9]|2\d|3[01])\.\d+\.\d+\b/,
]
const BANNED_GUIDE = [...BANNED_TEST_ENV, /localhost/, /127\.0\.0\.1/, /\.internal\b/, /\.local\b/]

/** Hosts the guides may link to besides hitly.net itself. */
const ALLOWED_EXTERNAL = [
  { hostname: 'github.com', paths: (p) => p.startsWith('/hitly-net/') },
  { hostname: 'cloud.hitly.net', paths: (p) => p === '/' || p === '/signup' || p.startsWith('/.well-known/') },
  // The MCP endpoint answers 405 to GET by design (POST-only Streamable HTTP),
  // and the guide says so; anything else there is a problem.
  { hostname: 'mcp.hitly.net', paths: (p) => p === '/mcp' || p.startsWith('/.well-known/'), statuses: [405] },
]

const failures = []
const ok = (message) => console.log(`  ok   ${message}`)
const fail = (message) => {
  failures.push(message)
  console.log(`  FAIL ${message}`)
}

async function get(url) {
  const response = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; HitlyAgentGuideCheck/1.0)' },
  })
  return { status: response.status, contentType: response.headers.get('content-type') ?? '', body: await response.text() }
}

/** Markdown links outside fenced code blocks (examples carry illustrative URLs). */
function markdownLinks(body) {
  const prose = body.replace(/^```[\s\S]*?^```/gm, '')
  return [...prose.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1])
}

async function checkRendered(path, body, banned = BANNED_GUIDE) {
  const result = await get(`${BASE_URL}${path}`)
  if (result.status !== 200) return fail(`${path} answered ${result.status}, expected 200`)
  if (!/^text\/markdown/.test(result.contentType)) {
    return fail(`${path} answered content-type "${result.contentType}", expected text/markdown`)
  }
  if (result.body.includes('<html') || result.body.includes('<!doctype')) {
    return fail(`${path} looks like an HTML shell, not plain Markdown`)
  }
  if (body !== undefined && result.body !== body) return fail(`${path} body differs from /agents.md`)
  for (const pattern of banned) {
    if (pattern.test(result.body)) return fail(`${path} contains a forbidden host or IP: ${pattern}`)
  }
  ok(`${path} 200 text/markdown, no private hosts`)
  return result.body
}

async function checkLinks(path, body) {
  const links = markdownLinks(body)
  if (links.length === 0) return fail(`${path} carries no links at all`)
  const seen = new Set()
  for (const href of links) {
    if (seen.has(href)) continue
    seen.add(href)
    const url = new URL(href)
    if (url.hostname === 'hitly.net' || url.hostname === 'www.hitly.net') {
      if (url.origin !== 'https://hitly.net') {
        fail(`${path}: off-site hitly.net link ${href}`)
        continue
      }
      const local = `${BASE_URL}${url.pathname}`
      const result = await fetch(local, { redirect: 'follow', signal: AbortSignal.timeout(20_000) })
        .then((r) => ({ status: r.status }))
        .catch((error) => ({ status: `error ${error.message}` }))
      if (result.status === 200) ok(`${path} -> ${url.pathname} 200`)
      else fail(`${path}: same-origin link ${href} answered ${result.status} on this server`)
      continue
    }
    const allowed = ALLOWED_EXTERNAL.find((host) => host.hostname === url.hostname && host.paths(url.pathname))
    if (!allowed) {
      fail(`${path}: link to a host outside the allowlist: ${href}`)
      continue
    }
    if (SKIP_EXTERNAL) {
      ok(`${path} -> ${href} (allowlisted, not fetched)`)
      continue
    }
    try {
      const response = await fetch(href, {
        redirect: 'follow',
        signal: AbortSignal.timeout(20_000),
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; HitlyAgentGuideCheck/1.0)' },
      })
      const expected = allowed.statuses ?? []
      if (response.status < 400 || expected.includes(response.status)) ok(`${path} -> ${href} ${response.status}`)
      else fail(`${path}: link ${href} answered ${response.status}`)
    } catch (error) {
      fail(`${path}: link ${href} did not resolve (${error.message})`)
    }
  }
}

console.log(`Checking agent guides served by ${BASE_URL}`)

const guide = await checkRendered('/agents.md')
if (guide !== undefined) {
  // The uppercase spelling and the .txt twin must be served by the same handler.
  for (const path of ['/AGENTS.md', '/agents.txt']) {
    const body = await checkRendered(path, guide)
    if (body !== undefined) await checkLinks(path, body)
  }
  const index = await checkRendered('/llms.txt')
  if (index !== undefined) await checkLinks('/llms.txt', index)
}

for (const path of RENDER_ONLY) await checkRendered(path, undefined, BANNED_TEST_ENV)

if (failures.length > 0) {
  console.error(`\n${failures.length} agent-guide check(s) failed:`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('\nAgent guides render and every link resolves.')
