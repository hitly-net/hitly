import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM, VirtualConsole } from 'jsdom'
import {
  renderConnectionsBootScript,
  anchorSelectorsWithEnv,
  SETTINGS_CONTENT_SELECTOR,
  SETTINGS_HEADER_SELECTOR,
} from './connections-boot.ts'
import { SETTINGS_BASE_PATH } from './settings-routes.ts'
import { HITLY_CARD_ID } from './hitly-connection-card.ts'
import type { ConnectionCardView } from './connection-cards.ts'

/**
 * Where the card lands, and what it looks like once it is there
 * (hitly-net/hitly#220).
 *
 * On Factory 0.30.0 the Connections title `h1` sits in a non-wrapping flex row,
 * so a block inserted as its next sibling ends up inside that row and is
 * clipped out of view. These tests boot the real script against the shipped
 * screen — a page header plus a `settings-layout-content` area holding the
 * native sections — and prove the section mounts above "Connected accounts"
 * and reads as one of Factory's own rows. The sheet's own behaviour lives in
 * connections-boot.sheet.test.ts.
 */

const MARK_PATHS: Array<{ d: string; fill?: string; stroke?: string }> = [
  { d: 'M88,56 L168,56 L168,216 L328,216 L328,56 L408,56 L408,456 L328,456 L328,296 L168,296 L168,456 L88,456 Z', fill: '#fafafa' },
  { d: 'M318 372 L362 416 L448 308', stroke: '#2563eb' },
]

/** The Connections screen as Factory 0.30.0 ships it. */
const SETTINGS_0_30 = `
<main>
  <div data-slot="settings-layout">
    <div data-slot="settings-page-header">
      <div class="flex min-w-0 flex-row flex-nowrap items-center justify-between gap-2">
        <div class="flex min-w-0 grow flex-col justify-center">
          <div class="flex items-center gap-2"><div class="truncate">
            <h1 class="truncate text-subheading leading-normal">Connections</h1>
          </div></div>
        </div>
        <div class="flex min-w-0 shrink-0 basis-auto items-center justify-end gap-2"></div>
      </div>
    </div>
    <div data-slot="settings-layout-content">
      <section aria-labelledby="connected-accounts-title">
        <header><div><h2 id="connected-accounts-title">Connected accounts</h2></div></header>
        <div data-slot="settings-container">
          <div data-slot="settings-item"><span>Slack</span></div>
        </div>
      </section>
    </div>
  </div>
</main>`

/** A heading-only page, the shape older Factory builds presented. */
const HEADING_ONLY = '<main><h2>Connections</h2></main>'

/**
 * The payload is the server's own `ConnectionCardView`, typed as such: the boot
 * tests can only assert what `/cards/api` really sends. A fixture that grows a
 * field the API does not have is how this file once passed while the row showed
 * nothing. Realistic ids throughout — the Factory route carries `fproj_…`, the
 * HITLy project `prj_…`, and the row must never confuse the two.
 */
function card(overrides: Partial<ConnectionCardView> = {}): ConnectionCardView {
  return {
    id: HITLY_CARD_ID,
    name: 'HITLy',
    description: 'Human-in-the-loop gates for planning, review, and questions.',
    icon: '',
    settingsPath: SETTINGS_BASE_PATH,
    status: 'connected',
    label: 'Connected',
    detail: 'https://hitly.example.com · project prj_672a1234abcd543e',
    baseUrl: 'https://hitly.example.com',
    projectId: 'prj_672a1234abcd543e',
    lastError: null,
    ...overrides,
  }
}

/** The factory whose settings page is open, as Factory 0.30.0 names it. */
const FACTORY_ID = 'fproj_19abdee7d7b94b2bb472a4c3241e4c0d'

interface Harness {
  document: Document
  window: any
  fetchCalls: string[]
  warns: unknown[][]
  section: () => Element | null
  rows: () => NodeListOf<Element>
  tick: (times?: number) => Promise<void>
}

async function boot(
  body: string,
  cards: ConnectionCardView[] = [card()],
  options: { url?: string; env?: Record<string, string | undefined> } = {},
): Promise<Harness> {
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', () => {})
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${body}</body></html>`, {
    url: options.url ?? `https://factory.example.com/factories/${FACTORY_ID}/settings/connections`,
    virtualConsole,
    runScripts: 'outside-only',
  })
  const win = dom.window as any
  const fetchCalls: string[] = []
  const warns: unknown[][] = []
  win.console.warn = (...args: unknown[]) => warns.push(args)
  win.fetch = async (url: string) => {
    fetchCalls.push(String(url))
    if (String(url).includes('/cards/api')) return { ok: true, status: 200, json: async () => ({ cards }) }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' }
  }
  win.eval(renderConnectionsBootScript({
    basePath: SETTINGS_BASE_PATH,
    // The server bakes the operator's override into the selector list, so the
    // harness does the same rather than inventing an option the script lacks.
    anchorSelectors: anchorSelectorsWithEnv(options.env),
    pollMs: 5,
    maxWaitMs: 2000,
  }))
  const harness: Harness = {
    document: dom.window.document,
    window: win,
    fetchCalls,
    warns,
    section: () => dom.window.document.querySelector('[data-hitly-connection-cards]'),
    rows: () => dom.window.document.querySelectorAll('[data-hitly-connection-cards] [data-slot="settings-item"]'),
    tick: async (times = 6) => {
      for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 1))
    },
  }
  await harness.tick()
  return harness
}

const contentOf = (document: Document) => document.querySelector(SETTINGS_CONTENT_SELECTOR)
const headerOf = (document: Document) => document.querySelector(SETTINGS_HEADER_SELECTOR)

test('the section mounts as the first child of the settings content area', async () => {
  const h = await boot(SETTINGS_0_30)
  const section = h.section()
  assert.ok(section, 'the card region is on the page')
  assert.equal(section!.parentElement, contentOf(h.document), 'it mounts in the section area, not the title row')
  assert.equal(contentOf(h.document)!.firstElementChild, section, 'it sits above "Connected accounts"')
  assert.notEqual(section!.parentElement, headerOf(h.document), 'never inside the page header')
  const title = h.document.querySelector('h1')!
  assert.equal(title.parentElement!.childElementCount, 1, 'nothing was inserted beside the title')
  assert.equal(h.document.querySelectorAll('[data-hitly-connection-cards]').length, 1)
})

test('a hidden mount candidate is skipped for the next visible one', async () => {
  const hidden = SETTINGS_0_30.replace(
    '<div data-slot="settings-layout-content">',
    '<div data-slot="settings-layout-content" aria-hidden="true">',
  )
  const h = await boot(hidden)
  const section = h.section()
  assert.ok(section, 'the card still appears')
  assert.equal(section!.parentElement, headerOf(h.document)!.parentElement, 'it falls back to just below the page header')
  assert.equal(headerOf(h.document)!.nextElementSibling, section, 'below the header, above the hidden area it replaced')
  assert.ok(!h.document.querySelector(`${SETTINGS_CONTENT_SELECTOR} [data-hitly-connection-cards]`), 'not inside the hidden node')
})

test('a title heading inside the settings layout is never used as an anchor', async () => {
  // Only the title row survives here: no content area, no header slot. Mounting
  // beside that h1 is the bug, so the card stays off the page instead.
  const h = await boot(
    '<main><div data-slot="settings-layout"><h1>Connections</h1></div></main>',
  )
  assert.equal(h.section(), null, 'the card is not inserted into the title row')
  assert.equal(h.document.querySelectorAll('h1 ~ [data-hitly-connection-cards]').length, 0)
})

test('a heading-only page still gets the section, beside the heading', async () => {
  const h = await boot(HEADING_ONLY)
  const section = h.section()
  assert.ok(section, 'the legacy shape still works')
  assert.equal(section!.previousElementSibling!.tagName, 'H2', 'mounted beside the heading, as before')
})

test('the operator anchor wins over the built-in mounts', async () => {
  const h = await boot(SETTINGS_0_30, [card()], { env: { HITLY_CONNECTION_CARDS_ANCHOR: '#mine' } })
  // The anchor is looked up on every render, so an operator can add it late.
  const marker = h.document.createElement('div')
  marker.id = 'mine'
  h.document.querySelector('main')!.appendChild(marker)
  h.document.dispatchEvent(new h.window.Event('hitly-settings-changed', { bubbles: true }))
  await h.tick()
  assert.equal(h.section()!.previousElementSibling, marker, 'inserted right after the operator anchor')
  assert.equal(h.section()!.parentElement, h.document.querySelector('main'))
})

test('the row is built like Factory’s own settings rows', async () => {
  const h = await boot(SETTINGS_0_30)
  const section = h.section()!
  const title = section.querySelector('h2')!
  assert.equal(section.getAttribute('aria-labelledby'), title.id, 'the header labels the section')
  assert.ok(title.id, 'with a real id')
  assert.equal(title.textContent, 'Integrations', 'its own section header, styled like the native ones')
  const pill = title.parentElement!.querySelector('.hitly-pill')!
  assert.equal(pill.textContent, 'Factory-wide', 'a factory-scoped screen shows the factory scope pill')
  assert.ok(pill.classList.contains('hitly-pill-scope'), 'the scope pill is the Factory badge kind')

  assert.equal(section.querySelector('[data-slot="settings-container"]')?.parentElement, section)
  const row = h.rows()[0]
  assert.ok(row, 'one row per card')
  assert.ok(row!.querySelector(':scope > [data-slot="settings-item-icon"]'), 'square icon tile on the left')
  const text = row!.querySelector(':scope > .hitly-card-main')!
  assert.equal(text.querySelector('.hitly-card-name')?.textContent, 'HITLy')
  assert.ok(text.querySelector('.hitly-card-name .hitly-brand-y'), 'the wordmark, not the emoji')
  assert.equal(
    text.querySelector('.hitly-card-desc')?.textContent,
    'hitly.example.com \u00B7 prj_672a\u2026543e',
    'host and a short project id, the full id stays on the settings page',
  )
  // The two ids look alike and mean different things; only HITLy's belongs here.
  assert.ok(!section.textContent!.includes(FACTORY_ID), 'the factory id never reaches the row')
  assert.ok(!section.textContent!.includes('672a1234abcd'), 'the project id is shown shortened')
  assert.equal(row!.querySelector('.hitly-card-status-connected')?.textContent, 'Connected', 'the status pill')
  const actions = row!.querySelector(':scope > .hitly-card-actions')!
  assert.equal(actions.querySelector('button.hitly-card-settings')?.textContent, 'Open settings')
  assert.equal(actions.querySelector('button.hitly-card-settings')?.tagName, 'BUTTON')
})

test('the HITLy mark is drawn as the house icon, not an emoji', async () => {
  const h = await boot(SETTINGS_0_30)
  const svg = h.document.querySelector('[data-slot="settings-item-icon"] svg')!
  assert.ok(svg, 'the tile holds the mark')
  assert.equal(svg.getAttribute('viewBox'), '0 0 512 512')
  assert.equal(svg.getAttribute('aria-hidden'), 'true')
  const paths = svg.querySelectorAll('path')
  assert.equal(paths.length, MARK_PATHS.length)
  assert.equal(paths[0].getAttribute('fill'), '#fafafa', 'the H')
  assert.equal(paths[1].getAttribute('stroke'), '#2563eb', 'the blue check')
  assert.equal(paths[1].getAttribute('stroke-width'), '52')
  assert.ok(!h.rows()[0]!.textContent!.includes('\u{1F91D}'), 'the emoji is gone')
})

test('a non-HITLy card keeps its own glyph in the tile', async () => {
  const h = await boot(SETTINGS_0_30, [
    card({ id: 'other', name: 'Other', icon: '\u{1F527}', baseUrl: null, projectId: null, detail: null }),
  ])
  assert.equal(h.document.querySelector('[data-slot="settings-item-icon"] svg'), null, 'no mark for a foreign card')
  assert.equal(h.document.querySelector('[data-slot="settings-item-icon"]')?.textContent, '\u{1F527}')
})

test('the cards request carries the factory project from the SPA route', async () => {
  const h = await boot(SETTINGS_0_30)
  assert.ok(
    h.fetchCalls.some((url) => url === `${SETTINGS_BASE_PATH}/cards/api?factoryProjectId=${FACTORY_ID}`),
    `the route's factory id is passed through, got ${h.fetchCalls.join(', ')}`,
  )
})

test('off a factory route the card aggregates and the pill says org-wide', async () => {
  const h = await boot(SETTINGS_0_30, [card()], { url: 'https://factory.example.com/settings/connections' })
  assert.ok(h.fetchCalls.some((url) => url === `${SETTINGS_BASE_PATH}/cards/api`), 'no project id is invented')
  assert.equal(h.section()!.querySelector('.hitly-pill')?.textContent, 'Org-wide')
})

test('a card reporting a failure shows it, and stays operable', async () => {
  const h = await boot(SETTINGS_0_30, [
    card({ status: 'error', label: 'HITLy unreachable', baseUrl: null, projectId: null, lastError: 'fetch failed' }),
  ])
  assert.equal(h.section()!.querySelector('.hitly-card-status-error')?.textContent, 'HITLy unreachable')
  assert.equal(h.section()!.querySelector('.hitly-card-error')?.textContent, 'fetch failed', 'the row explains itself')
  assert.ok(h.section()!.querySelector('button.hitly-card-settings'), 'settings stay reachable')
})

test('a card without a structured identity falls back to its own one-liner', async () => {
  // Not every card knows a host and a project id; the server's `detail` line is
  // then the whole description, and it must still reach the row.
  const h = await boot(SETTINGS_0_30, [
    card({ id: 'other', name: 'Other', baseUrl: null, projectId: null, detail: '3 workspaces, 1 on env fallback' }),
  ])
  const row = h.rows()[0]!
  assert.equal(row.querySelector('.hitly-card-desc')?.textContent, '3 workspaces, 1 on env fallback')
  assert.ok(!row.textContent!.includes(FACTORY_ID), 'and the factory id is not offered as a substitute')
})

test('the styling is the native settings vocabulary, in Factory tokens', async () => {
  const h = await boot(SETTINGS_0_30)
  const css = [...h.document.querySelectorAll('style')].map((node) => node.textContent ?? '').join('\n')
  assert.ok(css, 'the section ships its own rules')
  // Card surface, row, tile, pills and the outlined action all read from the
  // Factory variables, so the row follows the theme in light and dark.
  for (const token of [
    '--card',
    '--border',
    '--radius-xl',
    '--radius-lg',
    '--spacing-avatar-md',
    '--spacing-icon-md',
    '--spacing-control-sm',
    '--badge-blue-subtle',
    '--badge-green-subtle',
    '--muted-foreground',
  ]) {
    assert.ok(css.includes(`var(${token},`), `the stylesheet reads ${token} from Factory`)
  }
  // Nothing in the injected markup leans on a Factory utility class: those are
  // generated at build time and an injected node cannot count on them existing.
  const classes = [...h.section()!.querySelectorAll('[class]')]
    .flatMap((node) => [...node.classList])
    .concat([...h.section()!.classList])
  assert.ok(classes.length > 0)
  assert.deepEqual(
    classes.filter((name) => !name.startsWith('hitly-')),
    [],
    'every class on the injected nodes is ours',
  )
})

test('one section per page, no matter how often the SPA repaints', async () => {
  const h = await boot(SETTINGS_0_30)
  // The SPA re-appending its own section after ours must not duplicate the card.
  const content = contentOf(h.document)!
  content.appendChild(h.document.createElement('section'))
  h.document.dispatchEvent(new h.window.Event('hitly-settings-changed', { bubbles: true }))
  await h.tick()
  assert.equal(h.document.querySelectorAll('[data-hitly-connection-cards]').length, 1)
  assert.equal(content.firstElementChild, h.section(), 'still the first section in the area')
  assert.equal(h.rows().length, 1)
})
