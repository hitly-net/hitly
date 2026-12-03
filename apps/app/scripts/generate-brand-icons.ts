/**
 * Renders every committed HITLy raster brand derivative from the single brand
 * master, apps/app/public/icon.svg. Deterministic: same input -> byte-identical
 * output, so the generated files are committed and reviewed like source.
 *
 * Two consumers, one rasteriser:
 *   - apps/app/public      -> cloud.hitly.net (apple-touch-icon)
 *   - apps/mcp/assets      -> mcp.hitly.net (favicon, icons advertised by
 *                             serverInfo.icons; served by @hitly/mcp with no
 *                             raster dependency of its own)
 *
 *   yarn workspace @hitly/app icons:generate
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'

const here = dirname(fileURLToPath(import.meta.url))
const appRoot = join(here, '..')
const masterSvgPath = join(appRoot, 'public', 'icon.svg')
const mcpAssetsDir = join(appRoot, '..', 'mcp', 'assets')

type Raster = { out: string; size: number }

/** PNG derivatives, all RGBA (the mark has a dark plate, so no opaque variant). */
const rasters: Raster[] = [
  // cloud.hitly.net: iOS/AOSP home-screen and browser-tab tile.
  { out: join(appRoot, 'public', 'apple-touch-icon.png'), size: 180 },
  // mcp.hitly.net: advertised in serverInfo.icons and served verbatim.
  { out: join(mcpAssetsDir, 'apple-touch-icon.png'), size: 180 },
  { out: join(mcpAssetsDir, 'icon-192.png'), size: 192 },
  { out: join(mcpAssetsDir, 'icon-512.png'), size: 512 },
]

/** Favicon payload: a 32px PNG wrapped in a real ICO container (see encodeIco). */
const FAVICON_SIZE = 32

const masterSvg = readFileSync(masterSvgPath, 'utf8')

function renderPng(svg: string, size: number): Buffer {
  const rendered = new Resvg(svg, {
    fitTo: { mode: 'width', value: size },
    background: 'rgba(0,0,0,0)',
  }).render()
  const png = Buffer.from(rendered.asPng())
  // IHDR is the first chunk: 8-byte signature, 4-byte length, "IHDR", then
  // width and height. Asserting here keeps a silently mis-sized asset from
  // being committed and advertised to MCP clients at the wrong size.
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  if (width !== size || height !== size) {
    throw new Error(`rendered ${size}px icon came out ${width}x${height}`)
  }
  return png
}

/**
 * Minimal ICO container: ICONDIR + one ICONDIRENTRY + the PNG payload.
 *
 * An ICO that merely carries PNG bytes under an .ico name (what a naive
 * rename produces) is what the 32px entry embeds here deliberately: the
 * container is real, so the file is a genuine icon (icon) file and clients
 * that sniff the container rather than the extension still accept it.
 */
function encodeIco(png: Buffer, size: number): Buffer {
  const header = Buffer.alloc(6 + 16)
  header.writeUInt16LE(0, 0) // reserved, must be zero
  header.writeUInt16LE(1, 2) // type 1 = icon
  header.writeUInt16LE(1, 4) // one image
  header.writeUInt8(size >= 256 ? 0 : size, 6) // width (0 means 256)
  header.writeUInt8(size >= 256 ? 0 : size, 7) // height (0 means 256)
  header.writeUInt8(0, 8) // palette entries: none, 32-bit PNG
  header.writeUInt8(0, 9) // reserved
  header.writeUInt16LE(1, 10) // colour planes
  header.writeUInt16LE(32, 12) // bits per pixel
  header.writeUInt32LE(png.length, 14) // payload size
  header.writeUInt32LE(header.length, 18) // payload offset
  return Buffer.concat([header, png])
}

mkdirSync(mcpAssetsDir, { recursive: true })

// The master itself is advertised by serverInfo.icons as an SVG source, so the
// MCP server serves the very same bytes rather than a copy that can drift.
copyFileSync(masterSvgPath, join(mcpAssetsDir, 'icon.svg'))
console.log(`wrote ${mcpAssetsDir}/icon.svg (copy of public/icon.svg)`)

for (const raster of rasters) {
  const png = renderPng(masterSvg, raster.size)
  mkdirSync(dirname(raster.out), { recursive: true })
  writeFileSync(raster.out, png)
  console.log(`wrote ${raster.out.replace(`${appRoot}/`, '')} ${raster.size}x${raster.size} (${png.length} bytes)`)
}

const favicon = encodeIco(renderPng(masterSvg, FAVICON_SIZE), FAVICON_SIZE)
writeFileSync(join(mcpAssetsDir, 'favicon.ico'), favicon)
console.log(`wrote ${mcpAssetsDir}/favicon.ico (${FAVICON_SIZE}x${FAVICON_SIZE}, ${favicon.length} bytes)`)
