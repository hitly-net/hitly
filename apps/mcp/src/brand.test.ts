import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { BRAND_ASSETS, MCP_PUBLIC_ORIGIN, SERVER_TITLE, WEBSITE_URL, serverIcons } from './brand.ts'
import { SERVER_NAME } from './server.ts'
import { startHarness, TEST_KEY } from './test-helpers.ts'

const here = dirname(fileURLToPath(import.meta.url))
const assetsDir = join(here, '..', 'assets')
const masterSvgPath = join(here, '..', '..', 'app', 'public', 'icon.svg')

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '0' } },
}

async function rawInitialize(url: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${url}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${TEST_KEY}`,
      ...headers,
    },
    body: JSON.stringify(initialize),
  })
  assert.equal(res.status, 200)
  return (await res.json()) as { result: { serverInfo?: Record<string, unknown> } }
}

function pngDims(bytes: Buffer): { width: number; height: number } {
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'not a PNG')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/**
 * Literal content-type pins (mutant B6): what each brand path must be
 * served with, written independently of BRAND_ASSETS — the server takes
 * its header from that table, so asserting the header against the
 * table's own contentType lets a manifest type flip pass the suite.
 * Adding a brand asset therefore requires a pin here too.
 */
const EXPECTED_CONTENT_TYPES: Record<string, string> = {
  '/icon-512.png': 'image/png',
  '/icon-192.png': 'image/png',
  '/apple-touch-icon.png': 'image/png',
  '/icon.svg': 'image/svg+xml',
  '/favicon.ico': 'image/vnd.microsoft.icon',
}

test('initialize returns HITLy display identity, not just the machine name', async () => {
  const h = await startHarness()
  try {
    const { result } = await rawInitialize(h.url)
    const info = result.serverInfo as Record<string, unknown>
    // `name` stays the client-keyed identifier; `title` is what connector
    // lists render, and without it Grok showed a grey letter tile.
    assert.equal(info.name, SERVER_NAME)
    assert.equal(info.title, SERVER_TITLE)
    assert.equal(info.title, 'HITLy')
    assert.equal(info.websiteUrl, WEBSITE_URL)
    assert.equal(Array.isArray(info.icons) && info.icons.length > 0, true, 'icons must be non-empty')
  } finally {
    await h.close()
  }
})

test('serverInfo.icons point at the MCP origin and cover SVG and PNG', async () => {
  const h = await startHarness()
  try {
    const { result } = await rawInitialize(h.url)
    const icons = result.serverInfo!.icons as { src: string; mimeType?: string; sizes?: string[] }[]
    for (const icon of icons) {
      const url = new URL(icon.src)
      assert.equal(url.origin, MCP_PUBLIC_ORIGIN, `icon src ${icon.src} must be absolute on the hosted origin`)
      assert.equal(url.protocol, 'https:')
    }
    const mimeTypes = icons.map((icon) => icon.mimeType)
    assert.ok(mimeTypes.includes('image/svg+xml'), 'advertises an SVG source')
    assert.ok(mimeTypes.includes('image/png'), 'advertises PNG tiles')
    // Raster entries declare the size clients pick tiles by.
    for (const icon of icons.filter((entry) => entry.mimeType === 'image/png')) {
      assert.ok(icon.sizes?.length, `${icon.src} must declare sizes`)
    }
  } finally {
    await h.close()
  }
})

test('icons are absolute against HITLY_MCP_PUBLIC_URL when the operator sets it', async () => {
  const h = await startHarness({ env: { HITLY_MCP_PUBLIC_URL: 'https://mcp.example.test:8443' } })
  try {
    const { result } = await rawInitialize(h.url)
    const icons = result.serverInfo!.icons as { src: string }[]
    assert.ok(icons.length > 0)
    for (const icon of icons) {
      assert.equal(new URL(icon.src).origin, 'https://mcp.example.test:8443', icon.src)
    }
  } finally {
    await h.close()
  }
})

test('every advertised icon is served by this server', async () => {
  const h = await startHarness({ env: { HITLY_MCP_PUBLIC_URL: 'https://mcp.example.test' } })
  try {
    const { result } = await rawInitialize(h.url)
    const icons = result.serverInfo!.icons as { src: string }[]
    for (const icon of icons) {
      const path = new URL(icon.src).pathname
      const res = await fetch(`${h.url}${path}`)
      assert.equal(res.status, 200, `${path} advertised in serverInfo.icons must be fetchable`)
    }
  } finally {
    await h.close()
  }
})

test('brand assets are served unauthenticated with the right type, length and caching', async () => {
  const h = await startHarness()
  try {
    for (const asset of BRAND_ASSETS) {
      // No Authorization header anywhere: a connector list renders these before
      // the user has any credentials.
      const res = await fetch(`${h.url}${asset.path}`)
      assert.equal(res.status, 200, asset.path)
      assert.equal(res.headers.get('content-type'), EXPECTED_CONTENT_TYPES[asset.path], `${asset.path} served type`)
      const bytes = readFileSync(join(assetsDir, asset.file))
      assert.equal(res.headers.get('content-length'), String(bytes.length), asset.path)
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes, `${asset.path} body`)
      assert.equal(res.headers.get('cache-control'), 'public, max-age=86400', asset.path)
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', asset.path)
      assert.equal(res.headers.get('www-authenticate'), null, `${asset.path} must not challenge`)
    }
  } finally {
    await h.close()
  }
})

test('committed raster sizes match the sizes advertised in serverInfo.icons', () => {
  const advertised = new Map(serverIcons(MCP_PUBLIC_ORIGIN).flatMap((icon) => (icon.sizes ?? []).map((size) => [icon.src, size] as const)))
  assert.ok(advertised.size >= 4)
  for (const asset of BRAND_ASSETS) {
    if (!asset.sizes) continue
    assert.deepEqual(asset.sizes, [advertised.get(`${MCP_PUBLIC_ORIGIN}${asset.path}`)], `${asset.path} advertisement`)
    // Keyed by path extension, never by the declared type — a manifest flip
    // must not skip the byte check (the ICO is checked as a container elsewhere).
    if (!asset.path.endsWith('.png')) continue
    const { width, height } = pngDims(readFileSync(join(assetsDir, asset.file)))
    const [w, h] = asset.sizes[0]!.split('x').map(Number)
    assert.deepEqual({ width, height }, { width: w, height: h }, `${asset.path} pixels vs declared size`)
  }
})

test('the favicon is a real ICO container wrapping a 32px PNG, and the SVG matches the brand master', () => {
  const ico = readFileSync(join(assetsDir, 'favicon.ico'))
  assert.equal(ico.readUInt16LE(0), 0, 'ICONDIR reserved')
  assert.equal(ico.readUInt16LE(2), 1, 'ICONDIR type must be icon (1)')
  assert.equal(ico.readUInt16LE(4), 1, 'one image entry')
  const size = ico.readUInt8(6)
  const payloadSize = ico.readUInt32LE(14)
  const payloadOffset = ico.readUInt32LE(18)
  assert.equal(size, 32)
  assert.equal(ico.readUInt8(7), size, 'ICO height mirrors width')
  assert.equal(payloadOffset, 22)
  assert.equal(payloadOffset + payloadSize, ico.length, 'entry covers the whole file')
  const payload = ico.subarray(payloadOffset)
  assert.deepEqual(pngDims(payload), { width: 32, height: 32 }, 'embedded PNG must be 32x32')

  // The served SVG is the app's brand master byte-for-byte, not a copy that can drift.
  assert.deepEqual(readFileSync(join(assetsDir, 'icon.svg')), readFileSync(masterSvgPath), 'icon.svg vs public/icon.svg')
})

test('brand paths answer GET only: other methods and unknown paths stay 404', async () => {
  const h = await startHarness()
  try {
    for (const asset of BRAND_ASSETS) {
      for (const method of ['POST', 'HEAD', 'PUT', 'DELETE'] as const) {
        const res = await fetch(`${h.url}${asset.path}`, { method, redirect: 'manual' })
        assert.equal(res.status, 404, `${method} ${asset.path}`)
      }
    }
    // A browser GETting the file with a suffix, or a traversal-looking path, is unknown.
    for (const path of ['/icon.png', '/icon-64.png', '/favicon.ico/', '/../assets/icon.svg', '/assets/icon-512.png']) {
      const res = await fetch(`${h.url}${path}`)
      assert.equal(res.status, 404, path)
    }
    // Health and the docs redirect keep working alongside the new routes.
    const health = await fetch(`${h.url}/healthz`)
    assert.equal(health.status, 200)
    const docs = await fetch(`${h.url}/mcp`, { redirect: 'manual', headers: { accept: 'text/html' } })
    assert.equal(docs.status, 302)
  } finally {
    await h.close()
  }
})

test('the asset table and the committed files agree', () => {
  const paths = BRAND_ASSETS.map((asset) => asset.path)
  assert.equal(new Set(paths).size, paths.length, 'no duplicate paths')
  assert.equal(new Set(BRAND_ASSETS.map((asset) => asset.file)).size, BRAND_ASSETS.length, 'no duplicate files')
  assert.deepEqual(
    BRAND_ASSETS.map((asset) => asset.path).slice().sort(),
    Object.keys(EXPECTED_CONTENT_TYPES).sort(),
    'every brand path pinned, no strays',
  )
  for (const asset of BRAND_ASSETS) {
    assert.match(asset.path, /^\/[a-z0-9._-]+$/, asset.path)
    assert.equal(asset.file, asset.path.slice(1), `${asset.path} filename must match its path`)
    assert.equal(asset.contentType, EXPECTED_CONTENT_TYPES[asset.path], `${asset.path} declared type`)
    assert.ok(readFileSync(join(assetsDir, asset.file)).length > 0, `${asset.file} must not be empty`)
  }
})
