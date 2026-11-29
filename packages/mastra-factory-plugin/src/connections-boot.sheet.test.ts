import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM, VirtualConsole } from 'jsdom'
import { renderConnectionsBootScript } from './connections-boot.ts'
import { SETTINGS_BASE_PATH } from './settings-routes.ts'
import { HITLY_CARD_ID } from './hitly-connection-card.ts'
import type { ConnectionCardView } from './connection-cards.ts'

/**
 * Behavioural tests for the settings sheet the bootstrap opens on the Factory
 * Settings → Connections screen (hitly-net/hitly#221). The static tests in
 * connections-boot.test.ts pin the safety contract; these run the real script
 * in a DOM so the sheet's own behaviour is proven, not asserted by regex.
 */

const PANEL_MARKUP = `<div class="hitly-settings" data-hitly-settings data-hitly-mode="panel"><form data-hitly-form><input name="hitlyApiKey"></form></div>`

/** A real `/cards/api` entry; the mount test pins the shape this must match. */
function cardResult(overrides: Partial<ConnectionCardView> = {}): ConnectionCardView {
  return {
    id: HITLY_CARD_ID,
    name: 'HITLy',
    description: 'Human-in-the-loop gates for planning, review, and questions.',
    icon: '',
    settingsPath: SETTINGS_BASE_PATH,
    status: 'connected',
    label: 'Connected',
    detail: 'https://hitly.example.com \u00B7 project prj_672a1234abcd543e',
    baseUrl: 'https://hitly.example.com',
    projectId: 'prj_672a1234abcd543e',
    lastError: null,
    ...overrides,
  }
}

interface Harness {
  window: any
  document: Document
  fetchCalls: string[]
  warns: unknown[][]
  renderCount: () => number
  fetchCards: () => number
  openButton: () => Element | undefined
  sheet: () => Element | null
  settingsChanged: () => void
  tick: (times?: number) => Promise<void>
}

async function boot(
  cards: unknown[],
  options: { panelStatus?: number; panelHtml?: string; cardsAfterChange?: unknown[] } = {},
): Promise<Harness> {
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', () => {}) // navigation-not-implemented and friends
  const dom = new JSDOM('<!doctype html><html><head></head><body><main><h2>Connections</h2></main></body></html>', {
    url: 'https://factory.example.com/factories/fproj_19abdee7d7b94b2bb472a4c3241e4c0d/settings/connections',
    virtualConsole,
    runScripts: 'outside-only',
  })
  const win = dom.window as any
  const fetchCalls: string[] = []
  const warns: unknown[][] = []
  win.console.warn = (...args: unknown[]) => warns.push(args)
  win.fetch = async (url: string) => {
    fetchCalls.push(String(url))
    if (String(url).includes('/cards/api')) {
      return { ok: true, status: 200, json: async () => ({ cards }) }
    }
    if (String(url).includes('/panel')) {
      const status = options.panelStatus ?? 200
      return {
        ok: status < 400,
        status,
        text: async () => options.panelHtml ?? PANEL_MARKUP,
      }
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' }
  }
  win.eval(renderConnectionsBootScript({ basePath: SETTINGS_BASE_PATH, pollMs: 5, maxWaitMs: 2000 }))
  const harness: Harness = {
    window: win,
    document: dom.window.document,
    fetchCalls,
    warns,
    renderCount: () => dom.window.document.querySelectorAll('[data-slot="settings-item"]').length,
    fetchCards: () => fetchCalls.filter((url) => url.includes('/cards/api')).length,
    openButton: () => dom.window.document.querySelector('[data-hitly-open-settings]') ?? undefined,
    settingsChanged: () => {
      // What settings-app does after a save: the event the bootstrap listens for,
      // and the next cards payload replacing the DOM the sheet was opened from.
      if (options.cardsAfterChange) cards = options.cardsAfterChange
      dom.window.document.dispatchEvent(new dom.window.Event('hitly-settings-changed', { bubbles: true }))
    },
    sheet: () => dom.window.document.querySelector('[data-hitly-sheet]'),
    tick: async (times = 6) => {
      for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 1))
    },
  }
  await harness.tick()
  return harness
}

test('the card renders the wordmark, the status, and a keyboard-operable Open settings', async () => {
  const h = await boot([cardResult()])
  assert.equal(h.renderCount(), 1, 'exactly one card')
  const name = h.document.querySelector('.hitly-card-name')!
  const mark = name.querySelector('.hitly-brand')!
  assert.ok(mark, 'the name is rendered as the house wordmark')
  assert.equal(mark.getAttribute('aria-label'), 'HITLy', 'screen readers hear the product name')
  assert.equal(name.textContent, 'HITLy', 'the mark reads as the product name')
  assert.equal(name.querySelector('sub.hitly-brand-y')?.textContent, 'y', 'the y is a real subscript')
  const button = h.openButton()!
  assert.ok(button, 'Open settings is present')
  assert.equal(button.tagName, 'BUTTON', 'a button, so Enter and Space work')
  assert.equal(button.getAttribute('data-settings-href'), SETTINGS_BASE_PATH, 'the page path stays as the fallback')
  assert.equal(h.document.querySelector('.hitly-card-status-connected')?.textContent, 'Connected')
})

test('a card without a settings path offers no dead control', async () => {
  const h = await boot([cardResult({ settingsPath: null })])
  assert.equal(h.renderCount(), 1)
  assert.equal(h.openButton(), undefined)
})

test('Open settings fetches the gated panel and shows it in a modal sheet', async () => {
  const h = await boot([cardResult()])
  h.openButton()!.dispatchEvent(new h.window.Event('click', { bubbles: true }))
  await h.tick()
  assert.ok(h.fetchCalls.some((url) => url === `${SETTINGS_BASE_PATH}/panel`), 'the fragment comes from the panel endpoint')
  const sheet = h.sheet()!
  assert.ok(sheet, 'the sheet is open')
  const dialog = sheet.querySelector('[role="dialog"]')!
  assert.equal(dialog.getAttribute('aria-modal'), 'true')
  assert.equal(dialog.getAttribute('aria-label'), 'HITLy settings')
  assert.ok(dialog.querySelector('[data-hitly-settings]'), 'the server fragment landed inside the dialog')
  const script = dialog.querySelector('script')
  assert.equal(script?.getAttribute('src'), `${SETTINGS_BASE_PATH}/settings-app.js`, 'behaviour is attached as a real script element')
  assert.equal(h.document.documentElement.getAttribute('data-hitly-sheet-open'), 'true', 'the page behind stops scrolling')
})

test('the sheet closes on Escape, on the close control, and on a backdrop click', async () => {
  const h = await boot([cardResult()])
  const trigger = h.openButton() as HTMLElement
  trigger.dispatchEvent(new h.window.Event('click', { bubbles: true }))
  await h.tick()
  assert.ok(h.sheet())

  h.document.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await h.tick(2)
  assert.equal(h.sheet(), null, 'Escape closes it')
  assert.equal(h.document.documentElement.hasAttribute('data-hitly-sheet-open'), false, 'scroll unlocks')
  assert.equal(h.document.activeElement, trigger, 'focus goes back to the control that opened it')

  trigger.dispatchEvent(new h.window.Event('click', { bubbles: true }))
  await h.tick()
  ;(h.sheet()!.querySelector('.hitly-sheet-close') as HTMLElement).click()
  await h.tick(2)
  assert.equal(h.sheet(), null, 'the close control closes it')

  trigger.dispatchEvent(new h.window.Event('click', { bubbles: true }))
  await h.tick()
  const dialog = h.sheet()!.querySelector('[role="dialog"]') as HTMLElement
  dialog.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true }))
  await h.tick(2)
  assert.ok(h.sheet(), 'a click inside the sheet keeps it open')
  ;(h.sheet() as HTMLElement).dispatchEvent(new h.window.MouseEvent('click', { bubbles: true }))
  await h.tick(2)
  assert.equal(h.sheet(), null, 'a backdrop click closes it')
})

test('only one sheet at a time, and the fragment is the only markup parsed', async () => {
  const h = await boot([cardResult()])
  const button = h.openButton() as HTMLElement
  button.dispatchEvent(new h.window.Event('click', { bubbles: true }))
  button.dispatchEvent(new h.window.Event('click', { bubbles: true }))
  await h.tick()
  assert.equal(h.document.querySelectorAll('[data-hitly-sheet]').length, 1, 'the second click replaces rather than stacks')
  assert.equal(h.document.querySelectorAll('[role="dialog"]').length, 1)
})

test('a failing panel fetch warns and falls back to the settings page', async () => {
  const h = await boot([cardResult()], { panelStatus: 500 })
  h.openButton()!.dispatchEvent(new h.window.Event('click', { bubbles: true }))
  await h.tick()
  assert.equal(h.sheet(), null, 'no half-open sheet is left behind')
  assert.ok(h.warns.length > 0, 'the failure is a warning')
  assert.equal(h.document.documentElement.hasAttribute('data-hitly-sheet-open'), false)
})

test('a save in the sheet refreshes the card statuses without reloading the page', async () => {
  const h = await boot([cardResult()])
  assert.equal(h.document.querySelector('.hitly-card-status-connected')?.textContent, 'Connected')
  const before = h.fetchCards()
  h.document.dispatchEvent(new h.window.Event('hitly-settings-changed', { bubbles: true }))
  await h.tick()
  assert.ok(h.fetchCards() > before, 'the cards endpoint is read again')
  assert.equal(h.renderCount(), 1, 'the card is re-rendered in place, not duplicated')
})

test('closing after a save returns focus to the re-rendered card, not the page body', async () => {
  const h = await boot([cardResult({ status: 'not-connected', label: 'Not connected' })], {
    cardsAfterChange: [cardResult({ status: 'connected', label: 'Connected' })],
  })
  const trigger = h.openButton() as HTMLElement
  trigger.dispatchEvent(new h.window.Event('click', { bubbles: true }))
  await h.tick()
  assert.ok(h.sheet(), 'the sheet is open')
  h.settingsChanged()
  await h.tick()
  assert.equal(trigger.isConnected, false, 'the save replaced the button that opened the sheet')
  h.document.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await h.tick(2)
  assert.equal(h.sheet(), null, 'Escape still closes it')
  const active = h.document.activeElement as HTMLElement | null
  assert.ok(active?.classList.contains('hitly-card-settings'), `focus returns to a live Open settings button, got ${active?.className || active?.tagName}`)
})
