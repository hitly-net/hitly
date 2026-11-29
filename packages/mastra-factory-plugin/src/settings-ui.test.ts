import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  HITLY_BRAND_LABEL,
  renderHitlyWordmark,
  renderSettingsBody,
  renderSettingsCss,
  renderSettingsDocument,
  renderSettingsFragment,
  renderSettingsRow,
  settingsConnectionView,
  type SettingsConnectionView,
} from './settings-ui.ts'
import { FACTORY_THEME_TOKENS } from './settings-theme.ts'

const WORDMARK = 'HITL<sub class="hitly-brand-y" aria-hidden="true">y</sub>'

const BASE_PATH = '/web/integrations/hitly/settings'

function view(overrides: Partial<SettingsConnectionView> = {}): SettingsConnectionView {
  return {
    factoryProjectId: 'fp_1',
    factoryName: 'Alpha',
    source: 'saved',
    hitlyBaseUrl: 'https://hitly.example.com',
    hitlyProjectId: 'prj_1',
    apiKeyMasked: '••••1234',
    signingSecretsConfigured: 1,
    gates: { planning: true, review: false },
    lastCallbackAt: '2026-11-28T12:00:00.000Z',
    lastError: null,
    ...overrides,
  }
}

function options(overrides: Partial<Parameters<typeof renderSettingsBody>[0]> = {}) {
  return {
    connections: [view()],
    orgProjects: [{ id: 'fp_1', name: 'Alpha' }, { id: 'fp_2', name: 'Beta' }],
    envFallbackActive: false,
    basePath: BASE_PATH,
    ...overrides,
  }
}

test('wordmark renders the house HITLy mark with an accessible name', () => {
  const mark = renderHitlyWordmark()
  assert.ok(mark.includes(WORDMARK), 'the subscript italic y is the house shape')
  assert.ok(mark.includes(`aria-label="${HITLY_BRAND_LABEL}"`), 'screen readers still read HITLy')
  assert.ok(mark.includes('role="img"'), 'the wordmark is announced as one label, not letters')
})

test('brand markup is used everywhere the plugin controls the markup', () => {
  const body = renderSettingsBody(options())
  assert.ok(body.includes(`data-hitly-label="HITLy"`), 'the table column header cell is labelled')
  assert.ok(body.includes(`<span class="hitly-inline-wordmark">${renderHitlyWordmark()}</span> project id`), 'the form label is branded')
  const page = renderSettingsDocument(options({ selectedFactoryProjectId: 'fp_1' }))
  assert.ok(page.includes(`<h1 class="hitly-title">${renderHitlyWordmark()} connections</h1>`), 'the page heading is branded')
  const empty = renderSettingsBody(options({ connections: [] }))
  assert.ok(empty.includes(`${renderHitlyWordmark()} connections will appear here`), 'the empty state is branded')
  // The bare word survives only where markup is impossible: <title>, aria-label, and the
  // data-hitly-label column key. Anywhere else it would be an unbranded "HITLy" on screen.
  assert.ok(!body.includes('>HITLy'), 'no visible text starts with the bare word')
  assert.ok(!page.replace(/<title>[^<]*<\/title>/, '').includes('>HITLy'), 'no visible text starts with the bare word')
})

test('connections render as pills and labelled cells that can reflow to cards', () => {
  const row = renderSettingsRow(view({ source: 'env' }))
  assert.ok(row.includes('data-hitly-status="env fallback"'), 'pill carries the machine status')
  assert.ok(row.includes('>Env fallback<'), 'pill shows the card-consistent label')
  assert.ok(renderSettingsRow(view()).includes('>Connected<'))
  for (const label of ['Factory', 'Status', 'HITLy', 'Gates', 'Last callback', 'Actions']) {
    assert.ok(row.includes(`data-hitly-label="${label}"`), `cell labelled ${label} for the mobile card layout`)
  }
  assert.ok(row.includes('data-fpid="fp_1"'), 'the route/client hooks are preserved')
  assert.ok(row.includes('data-hitly-action="test"') && row.includes('data-hitly-action="disconnect"'))
  assert.ok(row.includes('••••1234'), 'keys stay masked')
})

test('values are escaped before they reach the page', () => {
  const row = renderSettingsRow(view({ factoryName: '<script>alert(1)</script>', lastError: '<img src=x>' }))
  assert.ok(row.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(!row.includes('<script>alert(1)</script>'))
  assert.ok(!row.includes('<img src=x>'))
})

test('the view handed to the renderer cannot carry a secret', () => {
  const projection = settingsConnectionView({
    source: 'saved',
    factoryProjectId: 'fp_1',
    config: { gates: { planning: true } },
    status: {
      hitlyBaseUrl: 'https://hitly.example.com',
      projectId: 'prj_1',
      hitlyApiKey: 'htl_live_supersecret_1234',
      webhookSigningSecrets: ['whsec_verysecret_5678'],
      lastCallbackAt: null,
      lastError: null,
    },
  })
  assert.equal(projection.apiKeyMasked, '••••1234')
  assert.equal(projection.signingSecretsConfigured, 1)
  assert.doesNotMatch(JSON.stringify(projection), /supersecret|verysecret/)
})

test('the form keeps the field names and hooks the routes and client script use', () => {
  const body = renderSettingsBody(options({ selectedFactoryProjectId: 'fp_2' }))
  for (const name of ['factoryProjectId', 'factoryProjectIdText', 'hitlyBaseUrl', 'hitlyApiKey', 'projectId', 'webhookSigningSecret']) {
    assert.ok(body.includes(`name="${name}"`), `field ${name}`)
  }
  assert.ok(body.includes('<option value="fp_2" selected>'), 'the requested factory is preselected')
  assert.ok(body.includes('name="factoryProjectIdText" placeholder="factory project id" value="fp_2"'), 'and prefilled in the manual field')
  assert.match(body, /name="hitlyApiKey" type="password"/, 'secrets are write-only in the DOM')
  assert.match(body, /<pre data-hitly-result role="status" aria-live="polite"/, 'results are announced')
  // No native dialogs: disconnect confirmation happens inline (settings-app.ts).
  assert.ok(!body.includes('onclick') && !body.includes('<script'), 'markup carries no behavior')
})

test('every token the stylesheet consumes has a mirrored dark and light value', () => {
  const css = renderSettingsCss()
  const used = [...css.matchAll(/var\((--[a-z0-9-]+),/g)].map((match) => match[1]!)
  assert.ok(used.length > 20, `the stylesheet is token-driven (${used.length} references)`)
  for (const name of new Set(used)) {
    assert.ok(FACTORY_THEME_TOKENS.dark[name], `${name} is mirrored for dark`)
    assert.ok(FACTORY_THEME_TOKENS.light[name], `${name} is mirrored for light`)
  }
})

test('the sheet fragment is injectable content, the page is a document', () => {
  const fragment = renderSettingsFragment(options())
  assert.ok(fragment.startsWith('<style>'), 'the fragment brings its own styles')
  assert.ok(fragment.includes(`data-hitly-mode="panel"`))
  assert.ok(!fragment.includes('<script'), 'scripts are attached by the boot script, innerHTML would not run them')
  assert.ok(!fragment.includes('<header'), 'the dialog supplies its own title')

  const page = renderSettingsDocument(options({ selectedFactoryProjectId: 'fp_1' }))
  assert.ok(page.startsWith('<!doctype html>'))
  assert.ok(page.includes('<meta name="viewport" content="width=device-width, initial-scale=1">'), 'mobile needs the viewport meta')
  assert.ok(page.includes('<title>HITLy Connections</title>'))
  assert.ok(page.includes('mastracode.theme'), 'the theme bootstrap runs before paint')
  assert.ok(page.includes(':where(html.light){'), 'and the mirrored tokens are in the standalone document')
  assert.ok(page.includes('href="/factories/fp_1/settings/connections"'), 'and there is a way back to Factory settings')
  assert.ok(page.includes(`src="${BASE_PATH}/settings-app.js"`), 'the page loads the shared client script')
})
