import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Implementation } from '@modelcontextprotocol/sdk/types.js'

/**
 * HITLy identity as the MCP server presents it.
 *
 * `serverInfo.name` stays the machine identifier clients key configs and
 * allowlists on; `title` is the MCP spec's display name, which is what
 * connector lists render. Without `title` and `icons` a client falls back to a
 * letter tile, which is how HITLy showed up in Grok.
 */
export const SERVER_TITLE = 'HITLy'
export const WEBSITE_URL = 'https://hitly.net'

/** Canonical origin of the hosted MCP server, used when publicUrl is unset. */
export const MCP_PUBLIC_ORIGIN = 'https://mcp.hitly.net'

export interface BrandAsset {
  /** URL path the asset is served at on the MCP origin. */
  path: string
  /** Filename under ./assets. */
  file: string
  contentType: string
  /** Advertised in serverInfo.icons as '{width}x{height}'; absent for the SVG. */
  sizes?: string[]
}

/**
 * Everything the server serves as brand imagery. Exact paths only: these are
 * the sole unauthenticated static routes on a protocol endpoint, so matching
 * is by full pathname equality against this table (no prefixes, no composition
 * from the request). Files are generated and committed together with their
 * declared sizes by `yarn workspace @hitly/app icons:generate`.
 */
export const BRAND_ASSETS: readonly BrandAsset[] = [
  { path: '/icon-512.png', file: 'icon-512.png', contentType: 'image/png', sizes: ['512x512'] },
  { path: '/icon-192.png', file: 'icon-192.png', contentType: 'image/png', sizes: ['192x192'] },
  { path: '/apple-touch-icon.png', file: 'apple-touch-icon.png', contentType: 'image/png', sizes: ['180x180'] },
  // Last of the raster tiles: clients that only understand PNG take one above.
  { path: '/icon.svg', file: 'icon.svg', contentType: 'image/svg+xml' },
  { path: '/favicon.ico', file: 'favicon.ico', contentType: 'image/vnd.microsoft.icon', sizes: ['32x32'] },
]

const assetsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets')
const cache = new Map<string, Buffer>()

/** Read a committed brand asset, once. Throws if the asset table and disk drift. */
export function brandAssetBytes(asset: BrandAsset): Buffer {
  let bytes = cache.get(asset.file)
  if (bytes === undefined) {
    bytes = readFileSync(join(assetsDir, asset.file))
    cache.set(asset.file, bytes)
  }
  return bytes
}

/**
 * Find the brand asset served at a pathname, or undefined. Callers must also
 * require GET; anything else falls through to the 404.
 */
export function findBrandAsset(pathname: string): BrandAsset | undefined {
  return BRAND_ASSETS.find((asset) => asset.path === pathname)
}

type ServerIcons = NonNullable<Implementation['icons']>

/**
 * The `icons` entries for `serverInfo`, absolute against the origin clients
 * reach this server on (`HITLY_MCP_PUBLIC_URL`, else the hosted origin) so a
 * client can fetch them without knowing anything about this process.
 */
export function serverIcons(baseUrl: string): ServerIcons {
  const origin = new URL(baseUrl).origin
  return BRAND_ASSETS.map((asset) => ({
    src: `${origin}${asset.path}`,
    mimeType: asset.contentType,
    ...(asset.sizes ? { sizes: asset.sizes } : {}),
  }))
}
