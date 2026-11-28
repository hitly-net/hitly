import { test } from 'node:test'
import assert from 'node:assert/strict'

import { renderSettingsAppScript } from './settings-app.ts'

const script = renderSettingsAppScript({ basePath: '/web/integrations/hitly/settings' })

test('the client script is a self-contained classic script', () => {
  assert.ok(script.startsWith('(function () {'), 'an IIFE, loadable with a plain script tag')
  assert.doesNotThrow(() => new Function(script))
  for (const forbidden of ['import ', 'require(', 'export ', 'process.env', '__dirname']) {
    assert.ok(!script.includes(forbidden), `no ${forbidden}`)
  }
})

test('it posts to the settings endpoints with credentials', () => {
  assert.ok(script.includes('data-hitly-base-path'), 'the base path comes from the markup')
  assert.ok(script.includes('/web/integrations/hitly/settings'), 'with a sane fallback')
  for (const path of ["'/connect'", "'/test'", "'/disconnect'", "'/panel'"]) {
    assert.ok(script.includes(path), `posts to ${path}`)
  }
  assert.ok(script.includes("'POST'") && script.includes('credentials'))
  assert.ok(script.includes('factoryProjectIdText'), 'the manual factory id wins over the select')
})

test('it never raises a native dialog', () => {
  assert.ok(!/[^a-zA-Z]confirm\(/.test(script), 'disconnect confirmation is inline')
  assert.ok(script.includes('Confirm disconnect?'))
  assert.ok(script.includes("setAttribute('data-hitly-confirm', '1')"), 'and it takes two clicks')
})

test('page mode reloads, sheet mode does not touch the SPA', () => {
  assert.ok(script.includes('location.reload'), 'the standalone page refreshes by reloading')
  assert.ok(script.includes("'hitly-settings-changed'"), 'the sheet tells the boot script to refresh the cards')
  assert.ok(script.includes('new CustomEvent(CHANGED_EVENT'), 'dispatched as an event, not a reload')
  // The connections bootstrap subscribes on the document; an event fired on the
  // window never reaches it, and the card statuses silently go stale after a save.
  assert.match(script, /document\.dispatchEvent\(new CustomEvent\(CHANGED_EVENT/, 'the refresh event is dispatched where the boot script listens')
  assert.ok(script.includes("getAttribute('data-hitly-mode') === 'panel'"), 'and the two modes are distinguished')
  assert.ok(script.includes('__hitlySettingsBoot'), 'exposing boot for post-injection start-up')
})

test('results land in the live region as text', () => {
  assert.ok(script.includes("root.querySelector('[data-hitly-result]')"))
  assert.ok(script.includes('textContent'), 'never markup')
  assert.ok(!script.includes('innerHTML = pretty') && !script.includes('.innerHTML = prefix'), 'the result region is not a markup sink')
  assert.ok(script.includes("setAttribute('disabled'") || script.includes("removeAttribute('disabled')"), 'buttons are disabled while a request is in flight')
})
