import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// Sign-out must leave the sign-in screen ready for the next visit
// (hitly-net/hitly#251): the chosen instance stays, the last explicit
// self-hosted URL is remembered for the hosted form's prefill, and the
// HITLy Cloud button always lands on production Cloud. The mismatch
// dialog is only allowed while a token is held. No React renderer in the
// mobile suite, so the provider flow is pinned at the source level
// (same convention as session-expiry.test.ts).

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'providers', 'SessionProvider.tsx'), 'utf8')
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

test('the remembered hosted URL is a distinct persisted key', () => {
  assert.match(code, /const LAST_HOSTED_KEY = 'hitly\.lastHostedUrl'/)
  assert.match(code, /getItem\(LAST_HOSTED_KEY\)/)
  assert.match(code, /setLastHostedUrl\(storedLastHosted\)/)
})

test('signOut keeps the instance and the remembered hosted URL', () => {
  const signOut = code.match(/const signOut = useCallback\(async \(\) => \{[\s\S]*?\}, \[[^\]]*\]\)/)
  assert.ok(signOut, 'signOut must exist as a stable callback')
  assert.match(signOut[0], /await clearSession\(\)/)
  assert.doesNotMatch(signOut[0], /INSTANCE_KEY|LAST_HOSTED_KEY|deleteItem|persistInstance/)
  const clear = code.match(/const clearSession = useCallback\(async \(\) => \{[\s\S]*?\}, \[[^\]]*\]\)/)
  assert.ok(clear, 'clearSession must exist as a stable callback')
  assert.doesNotMatch(clear[0], /INSTANCE_KEY|LAST_HOSTED_KEY|persistInstance/)
})

test('chooseHosted records the last self-hosted URL after a successful probe', () => {
  const chooseHosted = code.match(/const chooseHosted = useCallback\([\s\S]*?\n  \)/)
  assert.ok(chooseHosted, 'chooseHosted must exist as a stable callback')
  assert.match(chooseHosted[0], /await persistInstance\(next\)/)
  assert.match(chooseHosted[0], /if \(!isCloudUrl\(next\.baseUrl\)\) \{/)
  assert.match(chooseHosted[0], /setItem\(LAST_HOSTED_KEY, next\.baseUrl\)/)
})

test('chooseCloud always targets production Cloud, never the remembered URL', () => {
  const chooseCloud = code.match(/const chooseCloud = useCallback\(async \(\) => \{[\s\S]*?\}, \[[^\]]*\]\)/)
  assert.ok(chooseCloud, 'chooseCloud must exist as a stable callback')
  assert.match(chooseCloud[0], /persistInstance\(\{ baseUrl: CLOUD_BASE_URL, label: CLOUD_LABEL \}\)/)
  assert.doesNotMatch(chooseCloud[0], /lastHostedUrl|LAST_HOSTED_KEY/)
})

test('resolveAttentionLink delegates to decideIncomingLink with the token as the gate', () => {
  const resolve = code.match(/const resolveAttentionLink = useCallback\([\s\S]*?\n  \)/)
  assert.ok(resolve, 'resolveAttentionLink must exist as a stable callback')
  assert.match(resolve[0], /decideIncomingLink\(\{/)
  assert.match(resolve[0], /signedIn: Boolean\(token\)/)
  assert.match(resolve[0], /linkBaseUrl: link\.instanceUrl/)
  // The dialog may only appear for a genuine signed-in mismatch.
  assert.match(resolve[0], /if \(decision\.action === 'mismatch'\) \{\s*setMismatch\(link\)/)
  // Signed out, the link's instance becomes the sign-in target instead.
  assert.match(resolve[0], /persistInstance\(instanceConfigForUrl\(decision\.targetBaseUrl\)\)/)
  // No comparison bypassing the token gate survives.
  assert.doesNotMatch(code, /urlsMatch/)
})

test('acceptMismatch switches instance, drops the session, and queues the link', () => {
  const accept = code.match(/const acceptMismatch = useCallback\(async \(\) => \{[\s\S]*?\n  \}, \[[^\]]*\]\)/)
  assert.ok(accept, 'acceptMismatch must exist as a stable callback')
  assert.match(accept[0], /persistInstance\(instanceConfigForUrl\(mismatch\.instanceUrl\)\)/)
  assert.match(accept[0], /await clearSession\(\)/)
  assert.match(accept[0], /await setPendingLink\(mismatch\)/)
  assert.match(accept[0], /setMismatch\(null\)/)
})

// ---- sign-in screens (same source-level convention) ----

const hostedSrc = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'app', '(auth)', 'hosted.tsx'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const sheetSrc = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'components', 'nav', 'InstanceMismatchSheet.tsx'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

test('hosted form prefills the remembered self-hosted URL', () => {
  assert.match(hostedSrc, /const \{ chooseHosted, lastHostedUrl \} = useSession\(\)/)
  assert.match(hostedSrc, /useState\(lastHostedUrl \?\? ''\)/)
})

test('mismatch sheet offers Switch to <instance> and keeps Stay here', () => {
  assert.match(sheetSrc, /const \{ mismatch, clearMismatch, acceptMismatch, instance \} = useSession\(\)/)
  assert.match(sheetSrc, /Switch to \{targetHost\}/)
  assert.match(sheetSrc, /await acceptMismatch\(\)\s*router\.replace\('\/\(auth\)\/login'\)/)
  assert.match(sheetSrc, /Stay here/)
  assert.match(sheetSrc, /onPress=\{clearMismatch\}/)
})
