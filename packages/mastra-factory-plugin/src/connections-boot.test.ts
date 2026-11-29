import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BOOT_SCRIPT_PATH,
  DEFAULT_ANCHOR_SELECTORS,
  DEFAULT_ANCHOR_TEXTS,
  SETTINGS_CONTENT_SELECTOR,
  SETTINGS_HEADER_SELECTOR,
  anchorSelectorsWithEnv,
  renderConnectionsBootScript,
} from './connections-boot.ts'
import { SETTINGS_BASE_PATH } from './settings-routes.ts'

/**
 * The bootstrap runs inside a third-party SPA it does not own, so these tests
 * pin the properties that keep that safe: it must parse on its own, stay
 * dependency-free, fail only by warning, and never render server text as HTML.
 */

const script = renderConnectionsBootScript({ basePath: SETTINGS_BASE_PATH })

test('the bootstrap is a self-contained script the browser can execute directly', () => {
  // Proves it parses standalone (no ESM, no bundler, no template leftovers).
  assert.doesNotThrow(() => new Function(script), 'the rendered bootstrap must be valid script text')
  assert.ok(script.startsWith('(function () {'), 'one immediately-invoked closure, no globals leaked')
  for (const forbidden of ['import ', 'require(', 'export ', 'process.env', '__dirname']) {
    assert.ok(!script.includes(forbidden), `no ${forbidden} — it is served raw to the browser`)
  }
})

test('it is pointed at the plugin settings base and the gated cards route beside it', () => {
  assert.ok(script.includes(`"basePath":${JSON.stringify(SETTINGS_BASE_PATH)}`))
  assert.ok(script.includes("OPT.basePath + '/cards/api'"), 'cards come from the same-origin, org-admin-gated API')
  assert.equal(BOOT_SCRIPT_PATH, `${SETTINGS_BASE_PATH}/cards/boot.js`, 'the patch tag and the route agree')
})

test('it stays inert when switched off or already booted', () => {
  assert.match(script, /globalThis\.__HITLY_FACTORY_UI_PATCH__ === false\)\s*return/)
  assert.match(script, /globalThis\.__HITLY_CONNECTIONS_BOOTED__/)
  assert.ok(
    script.indexOf('__HITLY_FACTORY_UI_PATCH__') < script.indexOf('var OPT'),
    'the off-switch is checked before any work happens',
  )
})

test('it finds the Connections screen by selector first, heading text second', () => {
  for (const selector of DEFAULT_ANCHOR_SELECTORS) assert.ok(script.includes(JSON.stringify(selector)))
  for (const text of DEFAULT_ANCHOR_TEXTS) assert.ok(script.includes(JSON.stringify(text)))
  assert.ok(
    script.indexOf('anyVisible(OPT.anchorSelectors)') < script.indexOf("querySelectorAll('h1, h2, h3')"),
    'selectors are tried before headings',
  )
})

test('it mounts in the settings content area, never beside the page title', () => {
  // On 0.30.0 the title `h1` sits in a non-wrapping flex row, so a block
  // inserted next to it is squeezed out of view (hitly-net/hitly#220).
  assert.ok(script.includes(JSON.stringify(SETTINGS_CONTENT_SELECTOR)), 'the section area is the primary mount')
  assert.ok(script.includes(JSON.stringify(SETTINGS_HEADER_SELECTOR)), 'the page header is the fallback mount')
  assert.match(script, /if \(content\) return \{ container: content, before: content\.firstChild, first: true \}/,
    'the card region goes first in the content area, where the native section rhythm lives')
  assert.match(script, /function inSettingsLayout\(node\)[\s\S]*?data-slot="settings-layout"/,
    'a heading inside the settings layout is recognised as a non-mountable title row')
  assert.match(script, /if \(!headingMatches\(heading\) \|\| isHidden\(heading\) \|\| inSettingsLayout\(heading\)\) continue;/,
    'a heading is only taken as an anchor outside that title row')
  assert.match(script, /function isHidden\(node\)[\s\S]*aria-hidden/, 'hidden nodes are not mount points')
})

test('untrusted card text reaches the DOM as text, never as markup', () => {
  // Exactly one HTML sink is allowed: the settings sheet's fragment, which is
  // this plugin's own org-admin-gated, secret-free markup (settings-ui.ts).
  const sinks = script.match(/\.innerHTML/g) ?? []
  assert.equal(sinks.length, 1, 'only the trusted panel fragment is parsed as markup')
  assert.match(script, /body\.innerHTML = markup;/)
  assert.ok(!/outerHTML|document\.write|insertAdjacentHTML/.test(script), 'no other HTML sinks')
  assert.match(script, /node\.textContent = value == null \? '' : String\(value\)/)
  assert.match(script, /text\(name, card\.name \|\| card\.id\)/, 'the name falls back to the id, still as text')
  assert.match(script, /text\(status, card\.label \|\| card\.status/)
  assert.match(script, /shown \|\| card\.detail \|\| card\.description \|\| ''/, 'the one-line description is server text too')
  assert.match(script, /path\.setAttribute\('d', spec\.d\)/, 'the HITLy mark is drawn from nodes, not markup')
})

test('the row reads as a native settings row', () => {
  // The card must be indistinguishable in style from Factory's own rows, so it
  // reproduces their structure (section → container → item → icon tile) and
  // their tokens, instead of Factory's build-time-generated class strings.
  assert.match(script, /section\.setAttribute\('aria-labelledby', TITLE_ID\)/)
  assert.match(script, /setAttribute\('data-slot', 'settings-container'\)/)
  assert.match(script, /setAttribute\('data-slot', 'settings-item'\)/)
  assert.match(script, /setAttribute\('data-slot', 'settings-item-icon'\)/)
  assert.match(script, /SCOPE_LABELS\[projectId \? 'factory' : 'org'\]/, 'a section without a scope pill looks unscoped')
  assert.match(script, /--card\b.*--border\b/s, 'the row container is built from Factory design tokens')
  assert.match(script, /var\(--badge-green-subtle,/, 'status pills use the Factory badge token families')
  assert.match(script, /function hostLabel\(value\)/, 'the row names the host, not the whole URL')
  assert.match(script, /raw\.slice\(0, 8\) \+ '\\u2026' \+ raw\.slice\(-4\)/, 'and only a short project id')
})

test('the card name is the house wordmark when the server says HITLy', () => {
  // Built from nodes, like the React HitlyWordmark: HITL + a subscript italic y.
  assert.match(script, /if \(String\(card\.name \|\| ''\) === BRAND\) appendWordmark\(name, BRAND\)/)
  assert.match(script, /el\('sub', 'hitly-brand-y'\)/)
  assert.match(script, /hitly-brand-y/)
  assert.match(script, /setAttribute\('aria-label', label\)/, 'the mark still reads as the product name to a screen reader')
})

test('Open settings opens a sheet in place, with the page as its fallback', () => {
  assert.match(script, /if \(card\.settingsPath\) \{[\s\S]*?el\('button', 'hitly-card-settings hitly-action'\)/, 'a real button, so it is keyboard-operable')
  assert.match(script, /setAttribute\('data-settings-href', String\(card\.settingsPath\)\)/, 'the page path is kept as the fallback')
  assert.ok(!script.includes('href="#"'), 'no dead link is rendered for a card without a settings page')
  assert.match(script, /setAttribute\('role', 'dialog'\)/)
  assert.match(script, /setAttribute\('aria-modal', 'true'\)/)
  assert.match(script, /OPT\.basePath \+ '\/panel'/, 'the sheet content comes from the gated panel endpoint')
  assert.match(script, /event\.key === 'Escape'/, 'Esc closes it')
  assert.match(script, /event\.target === host \|\| event\.target === backdrop\) closeSheet\(\)/, 'a backdrop click closes it')
  assert.match(script, /setAttribute\('aria-label', 'Close settings'\)/, 'and there is a visible close control')
  assert.match(script, /globalThis\.location\.assign\(href\)/, 'a failed fetch falls back to opening the page')
})

test('a save in the sheet refreshes the card statuses without a reload', () => {
  assert.match(script, /var CHANGED_EVENT = 'hitly-settings-changed'/)
  assert.match(script, /document\.addEventListener\(CHANGED_EVENT, onSettingsChanged\)/)
  assert.match(script, /function onSettingsChanged\(\)[\s\S]*?lastCards = null/, 'the cached statuses are dropped')
  assert.ok(!script.includes('location.reload'), 'the Factory SPA is never reloaded from the card')
})

test('every host-page interaction is guarded, so a broken observer cannot take Factory down', () => {
  assert.ok(script.includes('function warn()'), 'failures are console.warn, not throws')
  assert.ok(script.includes("catch (e) { warn("), 'the anchor lookup swallows failures')
  // Nothing may reject or throw out of the tick: the only console call is warn.
  assert.ok(!script.includes('console.error'), 'the host console stays clean of noise we cannot control')
  assert.ok(script.includes('MutationObserver'), 'the screen is watched, not polled flat out')
  assert.ok(script.includes('OPT.maxWaitMs'), 'watching gives up eventually instead of running forever')
})

test('the fetch sends the session and asks for json', () => {
  // The cards API and the panel fragment are both org-admin-gated, so the
  // Factory session cookie has to ride along (hitly-net/hitly#220).
  assert.match(script, /credentials:\s*'include'/)
  assert.match(script, /accept:\s*'application\/json'/)
  assert.equal((script.match(/credentials:\s*'include'/g) ?? []).length, 2, 'both plugin endpoints send it')
})

test('the fallback poll stops instead of watching the host page forever', () => {
  assert.match(script, /hasObserver = true/, 'the observer is the primary trigger, the interval the fallback')
  assert.match(script, /if \(!hasObserver\) return;\s*if \(lastCards \|\| Date\.now\(\) - started > OPT\.maxWaitMs\) clearInterval\(timer\)/,
    'with an observer attached, the poll ends once cards are up or the screen has clearly not come')
})

test('the operator anchor override is prepended, never replaces the built-in anchors', () => {
  assert.deepEqual(anchorSelectorsWithEnv({}), DEFAULT_ANCHOR_SELECTORS)
  assert.deepEqual(anchorSelectorsWithEnv({ HITLY_CONNECTION_CARDS_ANCHOR: '   ' }), DEFAULT_ANCHOR_SELECTORS)
  assert.deepEqual(anchorSelectorsWithEnv({ HITLY_CONNECTION_CARDS_ANCHOR: ' #conn ' }), [
    '#conn',
    ...DEFAULT_ANCHOR_SELECTORS,
  ])
})
