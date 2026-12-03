import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// A cold start must never hand the reviewer a sign-in screen pinned to a host
// they did not choose on this launch. The host an earlier build left in
// `hitly.instance` is a pre-selection for add-account and deep links, not a
// session: with no active token the reviewer picks the server again
// (hitly#276). Any path that does land on the sign-in screen — the deep-link
// redirects — therefore has to offer a way back to the chooser. Pinned at the
// source level, the way drawer-brand.test.ts pins the drawer's brand.

const here = dirname(fileURLToPath(import.meta.url))
const read = (...parts: string[]) => readFileSync(join(here, ...parts), 'utf8')

const appIndex = read('..', 'app', 'index.tsx')
const login = read('..', 'app', '(auth)', 'login.tsx')
const config = read('config.ts')
const session = read('providers', 'SessionProvider.tsx')

test('a signed-out cold start lands on the Cloud/hosted chooser', () => {
  assert.doesNotMatch(
    appIndex,
    /\(auth\)\/login/,
    'a remembered host must not send a signed-out launch straight to sign-in (hitly#276)',
  )
  assert.match(
    appIndex,
    /if\s*\(\s*!token\s*\|\|\s*!instance\s*\)\s*return\s*<Redirect\s+href="\/\(auth\)"\s*\/>/,
    'no token or no chosen server both go to the chooser (hitly#276)',
  )
  assert.match(appIndex, /<Redirect href="\/\(tabs\)" \/>/, 'a live session still opens the inbox')
})

test('the sign-in screen is never a dead end on the wrong host', () => {
  assert.match(
    login,
    /<Link href="\/\(auth\)" style=\{styles\.link\}>/,
    'sign-in must link back to the chooser (hitly#276)',
  )
  assert.match(login, /Use a different server/, 'the escape is labelled (hitly#276)')
  assert.match(login, /Cancel/, 'add-account mode keeps its Cancel instead')
})

test('the chooser cannot be repointed away from production Cloud', () => {
  assert.match(config, /CLOUD_BASE_URL = 'https:\/\/cloud\.hitly\.net'/)
  assert.match(session, /persistInstance\(\{ baseUrl: CLOUD_BASE_URL, label: 'HITLy Cloud' \}\)/)
  assert.match(session, /await probeInstance\(url\)/, 'hosted URLs are probed before they are remembered')
})
