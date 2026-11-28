import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM, VirtualConsole } from 'jsdom'
import { renderSettingsAppScript } from './settings-app.ts'
import { renderSettingsFragment, settingsConnectionView } from './settings-ui.ts'
import { SETTINGS_BASE_PATH } from './settings-routes.ts'

/**
 * The settings client runs in two hosts — the standalone page and the in-app
 * sheet — and the only difference that matters is what happens after a
 * successful save. These tests drive the real script against the real server
 * markup so that difference is observed rather than asserted by regex.
 */

const BASE = SETTINGS_BASE_PATH

function connection() {
  return settingsConnectionView({
    source: 'saved',
    factoryProjectId: 'fp_1',
    factoryName: 'Acme Factory',
    config: { gates: { planning: true, review: false, question: true } },
    status: {
      hitlyBaseUrl: 'https://hitly.example.com',
      projectId: 'prj_1',
      hitlyApiKey: 'htl_live_supersecret_1234',
      webhookSigningSecrets: ['whsec_verysecret_5678'],
      lastCallbackAt: '2026-11-28T10:00:00.000Z',
      lastError: null,
    },
  })
}

function fragment(): string {
  return renderSettingsFragment({
    connections: [connection()],
    orgProjects: [{ id: 'fp_1', name: 'Acme Factory' }],
    envFallbackActive: false,
    basePath: BASE,
    mode: 'panel',
  })
}

interface Recorded {
  url: string
  method: string
  body: unknown
  credentials: unknown
}

interface Harness {
  window: any
  document: Document
  requests: Recorded[]
  warns: unknown[][]
  confirmCalls: number
  navigations: string[]
  events: Array<{ detail: unknown }>
  submit: () => void
  click: (selector: string) => void
  result: () => string | null
  tick: (times?: number) => Promise<void>
  wait: (ms: number) => Promise<void>
}

async function mount(options: { mode?: 'panel' | 'page'; connectFails?: boolean } = {}): Promise<Harness> {
  const virtualConsole = new VirtualConsole()
  const navigations: string[] = []
  virtualConsole.on('jsdomError', (error: Error) => {
    // jsdom refuses navigation; that refusal is itself the evidence a reload was asked for.
    if (error.message.includes('navigation')) navigations.push(error.message)
  })
  const markup = fragment()
  const dom = new JSDOM(
    `<!doctype html><html><body><main>${markup}</main></body></html>`,
    { url: 'https://factory.example.com/factories/fp_1/settings/connections', virtualConsole, runScripts: 'outside-only' },
  )
  const win = dom.window as any
  if (options.mode === 'page') {
    win.document.querySelector('[data-hitly-settings]').setAttribute('data-hitly-mode', 'page')
  }
  const requests: Recorded[] = []
  const warns: unknown[][] = []
  let confirmCalls = 0
  win.console.warn = (...args: unknown[]) => warns.push(args)
  win.confirm = () => {
    confirmCalls++
    return true
  }
  win.fetch = async (url: string, init: any) => {
    requests.push({
      url: String(url),
      method: String(init?.method ?? 'GET'),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      credentials: init?.credentials,
    })
    const path = String(url).replace(BASE, '')
    if (path.startsWith('/panel')) return { ok: true, status: 200, text: async () => fragment() }
    if (path === '/connect' && options.connectFails) {
      return { ok: false, status: 400, json: async () => ({ ok: false, error: 'hitlyBaseUrl is required' }) }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  const events: Array<{ detail: unknown }> = []
  // Capture on the document: that is where the connections bootstrap listens, so
  // the sheet is only proven to refresh the cards if the event lands here.
  dom.window.document.addEventListener('hitly-settings-changed', (event: any) => events.push({ detail: event.detail }))
  win.eval(renderSettingsAppScript({ basePath: BASE }))
  const doc = dom.window.document
  const harness: Harness = {
    window: win,
    document: doc,
    requests,
    warns,
    get confirmCalls() {
      return confirmCalls
    },
    navigations,
    events,
    submit: () => {
      const form = doc.querySelector('[data-hitly-form]') as HTMLFormElement
      form.elements.namedItem('factoryProjectIdText').value = 'fp_manual'
      ;(form.elements.namedItem('hitlyBaseUrl') as HTMLInputElement).value = 'https://hitly.example.com'
      ;(form.elements.namedItem('hitlyApiKey') as HTMLInputElement).value = 'htl_live_new_0000'
      ;(form.elements.namedItem('projectId') as HTMLInputElement).value = 'prj_9'
      ;(form.elements.namedItem('webhookSigningSecret') as HTMLInputElement).value = 'whsec_new_1111'
      form.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }))
    },
    click: (selector: string) => (doc.querySelector(selector) as HTMLElement).click(),
    result: () => doc.querySelector('[data-hitly-result]')?.textContent ?? null,
    tick: async (times = 6) => {
      for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 1))
    },
    wait: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  }
  await harness.tick(2)
  return harness
}

test('connecting posts every field and resolves the factory from the manual field', async () => {
  const h = await mount()
  h.submit()
  await h.tick()
  const connect = h.requests.find((r) => r.url === `${BASE}/connect`)!
  assert.ok(connect, 'the form posts to the connect endpoint')
  assert.equal(connect.method, 'POST')
  assert.equal(connect.credentials, 'same-origin')
  assert.deepEqual(connect.body, {
    factoryProjectId: 'fp_manual',
    hitlyBaseUrl: 'https://hitly.example.com',
    hitlyApiKey: 'htl_live_new_0000',
    projectId: 'prj_9',
    webhookSigningSecret: 'whsec_new_1111',
  })
  assert.match(h.result() ?? '', /^ok: /)
})

test('a save in the sheet refreshes itself and tells the cards to update, without a reload', async () => {
  const h = await mount()
  h.submit()
  await h.tick()
  assert.equal(h.events.length, 1, 'the Connections cards are told to re-read')
  assert.deepEqual({ ...h.events[0].detail }, { factoryProjectId: 'fp_manual' })
  const panel = h.requests.find((r) => r.method === 'GET' && r.url.startsWith(`${BASE}/panel`))!
  assert.ok(panel, 'the fragment is re-fetched from the server')
  assert.match(panel.url, /factoryProjectId=fp_1/, 'for the factory that was displayed')
  assert.equal(h.document.querySelectorAll('[data-hitly-settings]').length, 1, 're-rendered in place, not stacked')
  assert.equal(h.navigations.length, 0, 'the Factory SPA is never reloaded')
})

test('a save on the standalone page reloads and stays quiet for the cards', async () => {
  const h = await mount({ mode: 'page' })
  h.submit()
  await h.tick()
  await h.wait(700) // the page-mode reload is deliberately deferred so the result is readable
  assert.equal(h.events.length, 0, 'page mode has no cards to notify')
  assert.equal(h.navigations.length, 1, 'the page reloads so the server can re-render it')
})

test('Test posts the saved factory, and Disconnect confirms inline rather than with a browser dialog', async () => {
  const h = await mount()
  h.click('[data-hitly-action="test"]')
  await h.tick()
  const test = h.requests.find((r) => r.url === `${BASE}/test`)!
  assert.deepEqual(test.body, { factoryProjectId: 'fp_1' })

  h.click('[data-hitly-action="disconnect"]')
  await h.tick(2)
  assert.equal(h.requests.some((r) => r.url === `${BASE}/disconnect`), false, 'the first click only arms the button')
  assert.equal(h.document.querySelector('[data-hitly-action="disconnect"]')?.textContent, 'Confirm disconnect?')
  h.click('[data-hitly-action="disconnect"]')
  await h.tick()
  const disconnect = h.requests.find((r) => r.url === `${BASE}/disconnect`)!
  assert.deepEqual(disconnect.body, { factoryProjectId: 'fp_1' })
  assert.equal(h.confirmCalls, 0, 'no native confirm dialog, which would look foreign in the sheet')
})

test('buttons are disabled while a request is in flight and re-enabled after', async () => {
  const h = await mount()
  let release: () => void = () => {}
  h.window.fetch = async (url: string, init: any) => {
    h.requests.push({ url: String(url), method: String(init?.method ?? 'GET'), body: undefined, credentials: init?.credentials })
    await new Promise<void>((resolve) => {
      release = resolve
    })
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  h.submit()
  await h.tick(2)
  const buttons = [...h.document.querySelectorAll('button')]
  assert.ok(buttons.length > 0)
  assert.ok(buttons.every((button: any) => button.hasAttribute('disabled')), 'every control is disabled mid-request')
  release()
  await h.tick(4)
  assert.ok([...h.document.querySelectorAll('button')].every((button: any) => !button.hasAttribute('disabled')), 'and restored afterwards')
})

test('a server error is reported in the result region, not thrown', async () => {
  const h = await mount({ connectFails: true })
  h.submit()
  await h.tick()
  assert.match(h.result() ?? '', /^error: /)
  assert.match(h.result() ?? '', /hitlyBaseUrl is required/)
  assert.equal(h.events.length, 0, 'a failed save does not tell the cards anything changed')
})

test('the client never leaks the stored secret into the DOM', async () => {
  const h = await mount()
  h.submit()
  await h.tick()
  const html = h.document.body.innerHTML
  assert.ok(!html.includes('htl_live_supersecret_1234'), 'the stored API key never appears')
  assert.ok(!html.includes('whsec_verysecret_5678'), 'nor the signing secret')
  assert.match(html, /••••1234/, 'the list shows the masked key from the server')
})
