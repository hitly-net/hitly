import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NextRequest } from 'next/server'
import { BRAND_ASSET_PATHS, isBrandAssetPath } from './constants'
import { metadata } from './app-metadata'
import { proxy } from '../proxy'

/**
 * Signed-out brand assets: branded emails reference /icon.svg (and the
 * other icons) from outside a session, so the auth proxy must never
 * redirect them to /login — and the allowlist must stay exact so no other
 * route opens up.
 *
 * Serving contract: every brand icon (the three SVGs plus the generated
 * apple-touch PNG) lives under public/, where Next serves it at its exact
 * path with content-type image/svg+xml or image/png (dev and production
 * alike). lib/brand-assets.test.ts pins that the files really are there —
 * passing the proxy is NOT the same as being served (an app/ file that
 * matches no Next metadata convention 404s), and /favicon-updater's swaps
 * depend on /icon-open.svg actually resolving. Because public/ files get no
 * automatic <link rel="icon">, lib/app-metadata.ts declares the favicon in
 * the root metadata. The CI workflow additionally GETs each path from a
 * real `next start` after the build step (byte-comparing bodies) and
 * asserts signed-out /login HTML carries the favicon link.
 */

const here = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.join(here, '../app')
const publicDir = path.join(here, '../public')

const ICON_FILE_PATTERN = /^(icon|apple-icon|apple-touch-icon|favicon)(-.*)?\.(svg|png|ico)$/
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function signedOut(pathname: string) {
  return proxy(new NextRequest(`http://localhost:3001${pathname}`))
}

/** Pathnames the favicon updater swaps in as the favicon href. */
function faviconUpdaterTargets(): string[] {
  const updater = fs.readFileSync(path.join(here, '../components/favicon-updater.tsx'), 'utf-8')
  return [...updater.matchAll(/'(\/[a-z0-9-]+\.svg)'/gi)].map((m) => m[1]!)
}

describe('brand assets are public', () => {
  it('passes every icon/logo asset in public/ signed-out (no redirect to /login)', () => {
    // Every brand icon file served by the app must be on the allowlist, so
    // a newly added icon cannot silently ship behind the login wall again.
    const onDisk = fs
      .readdirSync(publicDir)
      .filter((name) => ICON_FILE_PATTERN.test(name))
      .map((name) => `/${name}`)
    assert.ok(onDisk.includes('/icon.svg'), 'public/icon.svg exists (the email logo)')
    for (const asset of onDisk) {
      assert.ok(isBrandAssetPath(asset), `${asset} is on the brand-asset allowlist`)
    }
    // And each allowlisted path passes the proxy without a session cookie.
    for (const asset of BRAND_ASSET_PATHS) {
      const response = signedOut(asset)
      assert.equal(response.headers.get('location'), null, `${asset} must not redirect`)
      assert.ok(response.status < 300 || response.status >= 400, `${asset} must not be a redirect`)
    }
  })

  it('is exactly the brand-asset list: nothing else can join the public allowlist', () => {
    // The signed-out pass-through is limited to the brand assets — adding an
    // unrelated path (e.g. '/inbox') to BRAND_ASSET_PATHS fails this pin.
    assert.deepEqual(
      [...BRAND_ASSET_PATHS].sort(),
      ['/apple-icon.svg', '/apple-touch-icon.png', '/icon-open.svg', '/icon.svg'],
      'the public list is exactly the brand asset paths',
    )
    for (const notBrand of ['/inbox', '/favicon.ico', '/manifest.webmanifest', '/logo.svg']) {
      assert.equal(isBrandAssetPath(notBrand), false, `${notBrand} is not a brand asset`)
      assert.match(signedOut(notBrand).headers.get('location') ?? '', /\/login/, `${notBrand} still redirects`)
    }
  })

  it('still redirects a signed-out request for a protected route', () => {
    const response = signedOut('/settings/security')
    assert.match(response.headers.get('location') ?? '', /\/login/)
  })

  it('is an exact-path allowlist: nothing near a brand path slips through', () => {
    for (const near of ['/icon.svg/../../settings', '/icon.svgx', '/icons.svg', '/settings/icon.svg']) {
      assert.equal(isBrandAssetPath(near), false, `${near} must not be allowlisted`)
      const response = signedOut(near)
      assert.match(response.headers.get('location') ?? '', /\/login/, `${near} still redirects`)
    }
  })

  it('serves every allowlisted asset from public/ as real icon bytes (this is what makes them 200)', () => {
    // Next serves public/<name> at /<name> with content-type image/svg+xml
    // (image/png for the PNG), so an existing, well-formed public/<name> is
    // the runtime 200 for a signed-out GET (the proxy pin above proves the
    // middleware lets it through; the CI workflow GETs each path from a real
    // `next start`).
    const declared = metadata.icons as unknown as {
      icon: Array<{ url: string }>
      apple: Array<{ url: string; sizes: string }>
    }
    const appleSizes = new Map(declared.apple.map((entry) => [entry.url, entry.sizes]))
    for (const asset of BRAND_ASSET_PATHS) {
      assert.match(asset, /^\/[a-z0-9-]+\.(svg|png)$/, `${asset} is a plain public-root icon path`)
      const file = path.join(publicDir, asset.slice(1))
      assert.ok(fs.existsSync(file), `${asset} exists under public/ (otherwise it 404s)`)
      if (asset.endsWith('.svg')) {
        const body = fs.readFileSync(file, 'utf-8')
        assert.match(body, /<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, `${asset} is a valid SVG document`)
        assert.ok(body.length > 100, `${asset} is a real icon, not a stub`)
        continue
      }
      // The PNG is a generated derivative: check what a phone actually
      // downloads (IHDR dimensions), and that it matches the size the
      // metadata advertises, so the two can never drift apart.
      const bytes = fs.readFileSync(file)
      assert.deepEqual([...bytes.subarray(0, 8)], PNG_MAGIC, `${asset} is a PNG`)
      assert.equal(bytes.readUInt32BE(16), Number(appleSizes.get(asset)!.split('x')[0]), `${asset} width matches metadata sizes`)
      assert.equal(bytes.readUInt32BE(20), Number(appleSizes.get(asset)!.split('x')[1]), `${asset} height matches metadata sizes`)
      assert.ok(bytes.length > 100, `${asset} is a real icon, not a stub`)
    }
  })

  it('has no icon files left in app/ (they would shadow public/ and 404)', () => {
    // A file in app/ is only served when it matches a Next metadata icon
    // convention, and it takes precedence over public/ — an unmatched name
    // like icon-open.svg there 404s while hiding the working public/ copy.
    const inApp = fs.readdirSync(appDir).filter((name) => ICON_FILE_PATTERN.test(name))
    assert.deepEqual(inApp, [], 'brand icons live under public/, not app/')
  })

  it('serves every favicon-updater target (the swap to /icon-open.svg must not 404)', () => {
    const used = faviconUpdaterTargets()
    assert.deepEqual(
      [...new Set(used)].sort(),
      ['/icon-open.svg', '/icon.svg'],
      'the updater swaps between the two icon files',
    )
    for (const iconPath of used) {
      assert.ok(isBrandAssetPath(iconPath), `${iconPath} is public`)
      const file = path.join(publicDir, iconPath.slice(1))
      assert.ok(fs.existsSync(file), `${iconPath} exists under public/ so the swap resolves`)
      assert.match(
        fs.readFileSync(file, 'utf-8'),
        /<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/,
        `${iconPath} is a valid SVG document`,
      )
    }
  })

  it('declares the favicon and the apple-touch tile through root metadata (public/ files get no auto <link>)', () => {
    // Moving the SVGs to public/ removed Next's metadata-file injection of
    // <link rel="icon">; without an explicit icons entry, signed-out pages
    // (login, signup, reset, invite, verify-email) ship without a favicon.
    // The exported metadata object carries it, and the root layout must
    // re-export exactly that object (the CI workflow asserts the rendered
    // /login HTML for the real link).
    assert.deepEqual(metadata.icons, {
      icon: [{ url: '/icon.svg', type: 'image/svg+xml' }],
      apple: [{ url: '/apple-touch-icon.png', sizes: '180x180' }],
    }, 'metadata.icons is exactly the /icon.svg favicon and the apple-touch tile')
    const iconLink = (metadata.icons as { icon: Array<{ url: string; type: string }> }).icon[0]!
    assert.ok(isBrandAssetPath(iconLink.url), 'the metadata icon href is an allowlisted brand asset')
    const appleLink = (metadata.icons as { apple: Array<{ url: string }> }).apple[0]!
    assert.ok(isBrandAssetPath(appleLink.url), 'the apple-touch href is an allowlisted brand asset')

    const layout = fs.readFileSync(path.join(appDir, 'layout.tsx'), 'utf-8')
    assert.match(
      layout,
      /import \{ metadata \} from '@\/lib\/app-metadata'/,
      'the root layout imports the shared metadata module',
    )
    assert.match(layout, /export \{ metadata \}/, 'the root layout re-exports it as its metadata')
  })
})
