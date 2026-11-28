import assert from 'node:assert/strict'
import test from 'node:test'

import { renderConnectionsBootScript } from './connections-boot.ts'
import { renderSettingsCss, renderSettingsDocument, renderSettingsRow, settingsConnectionView } from './settings-ui.ts'

/**
 * There is no browser harness in this package, so the 360 px requirement is proven
 * statically: the stylesheet may not contain anything that forces the page wider than
 * the viewport, and every long string (URL, project id, error) must be allowed to wrap.
 */

const BASE_PATH = '/web/integrations/hitly/settings'

function rules(css: string): Array<{ selector: string; body: string }> {
  const out: Array<{ selector: string; body: string }> = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = re.exec(css))) {
    const selector = match[1].trim()
    if (selector.startsWith('@') || selector === '') continue
    out.push({ selector, body: match[2] })
  }
  return out
}

function declarations(css: string): Array<{ selector: string; property: string; value: string }> {
  const out: Array<{ selector: string; property: string; value: string }> = []
  for (const rule of rules(css)) {
    for (const decl of rule.body.split(';')) {
      const index = decl.indexOf(':')
      if (index < 0) continue
      out.push({
        selector: rule.selector,
        property: decl.slice(0, index).trim(),
        value: decl.slice(index + 1).trim(),
      })
    }
  }
  return out
}

function css(): string {
  return renderSettingsCss()
}

test('the settings subtree is border-box so padding cannot push it past the viewport', () => {
  assert.match(css(), /\.hitly-settings\{[^}]*box-sizing:border-box/)
  assert.match(css(), /\.hitly-settings \*,\.hitly-settings \*::before,\.hitly-settings \*::after\{box-sizing:border-box\}/)
})

test('no rule sets a fixed width that could overflow a 360px screen', () => {
  const allowed = new Set(['100%', '1px', '0', 'auto'])
  const offenders = declarations(css())
    .filter((decl) => decl.property === 'width')
    .filter((decl) => !allowed.has(decl.value) && !/^\d+(\.\d+)?%$/.test(decl.value))
    // Anything genuinely wide is a bug; 20rem is already wider than a small phone.
    .filter((decl) => {
      const rem = /^(\d+(\.\d+)?)rem$/.exec(decl.value)
      return !rem || Number(rem[1]) > 20
    })
  assert.deepEqual(offenders, [], `fixed widths in the settings stylesheet: ${JSON.stringify(offenders)}`)
})

test('form controls and buttons are full-width and capped at the viewport', () => {
  const decls = declarations(css())
  const field = decls.find((decl) => decl.selector.includes('.hitly-field input'))
  assert.ok(field, 'inputs are styled')
  assert.match(css(), /\.hitly-field input[^{]*\{[^}]*width:100%/i)
  assert.match(css(), /\.hitly-field input[^{]*\{[^}]*max-width:100%/i)
  assert.match(css(), /\.hitly-field input[^{]*\{[^}]*min-width:0/)
  assert.ok(
    decls.some((decl) => decl.selector.includes('.hitly-btn') && decl.property === 'max-width' && decl.value === '100%'),
    'buttons never exceed the viewport',
  )
})

test('below the mobile breakpoint rows stack into cards with labels and block buttons', () => {
  assert.match(css(), /@media \(max-width:40rem\)/)
  // Table rows become stacked blocks and the header is hidden accessibly rather than removed.
  assert.match(css(), /\.hitly-table[^{]*tbody[^{]*tr[^{]*td\{[^}]*display:block/)
  assert.match(css(), /\.hitly-table thead\{[^}]*clip-path:inset\(50%\)/)
  // Each stacked cell carries its own label, supplied by data-hitly-label.
  assert.match(css(), /\.hitly-table td::before\{content:attr\(data-hitly-label\)/)
  // Primary and row actions go full width.
  assert.match(css(), /\.hitly-row-actions \.hitly-btn\{[^}]*width:100%/)
  assert.match(css(), /\.hitly-btn-block\{width:100%\}/)
  // The brand column keeps the house wordmark instead of a plain attr() label on phones.
  assert.match(css(), /\.hitly-table td\[data-hitly-brand-label\]::before\{content:none\}/)
  assert.match(css(), /\.hitly-cell-brand\{display:block;flex:0 0 100%\}/)
})

test('every rendered table cell exposes a data-hitly-label for the stacked mobile layout', () => {
  const row = renderSettingsRow(
    settingsConnectionView({
      source: 'saved',
      orgId: 'org_1',
      factoryProjectId: 'fp_1',
      factoryName: 'Alpha',
      config: { gates: { planning: true } },
      status: { hitlyBaseUrl: 'https://hitly.example.com', projectId: 'prj_1', hitlyApiKey: 'htl_live_supersecret_1234', webhookSigningSecrets: [] },
    }),
  )
  const cells = row.match(/<td[^>]*>/g) ?? []
  assert.ok(cells.length >= 5, `expected the row to render cells, got ${cells.length}`)
  for (const cell of cells) {
    assert.match(cell, /data-hitly-label="[^"]+"/, `cell without a mobile label: ${cell}`)
  }
  // The one cell whose label is the brand carries the real wordmark for mobile instead.
  assert.match(row, /<td data-hitly-label="HITLy" data-hitly-brand-label="true" class="hitly-url"><span class="hitly-cell-brand"><span class="hitly-wordmark"/)
})

test('long values wrap instead of forcing horizontal scroll', () => {
  for (const selector of ['.hitly-table th,.hitly-table td', '.hitly-meta', '.hitly-result']) {
    const body = rules(css()).find((rule) => rule.selector === selector)?.body
    assert.ok(body, `${selector} is styled`)
    if (selector === '.hitly-table th,.hitly-table td') assert.match(body, /overflow-wrap:anywhere/)
  }
  // nowrap is only ever allowed on short, non-wrappable content.
  const nowrap = declarations(css()).filter((decl) => decl.property === 'white-space' && decl.value === 'nowrap')
  for (const decl of nowrap) {
    assert.doesNotMatch(decl.selector, /url|meta|error|td\b/, `long text must not be nowrap: ${decl.selector}`)
  }
})

test('the side sheet is a right-hand drawer that becomes full-screen on phones', () => {
  const boot = renderConnectionsBootScript({ basePath: BASE_PATH })
  assert.match(boot, /\.hitly-sheet\{[^}]*width:100%/)
  assert.match(boot, /\.hitly-sheet\{[^}]*max-width:38rem/)
  assert.match(boot, /@media \(max-width:40rem\)\{\.hitly-sheet\{max-width:none/)
  assert.match(boot, /\.hitly-sheet-backdrop\{position:fixed;inset:0/)
  assert.match(boot, /html\[data-hitly-sheet-open\]\{overflow:hidden\}/)
})

test('the standalone page opts into device width', () => {
  const page = renderSettingsDocument({
    connections: [],
    orgProjects: [],
    envFallbackActive: false,
    selectedFactoryProjectId: undefined,
    basePath: BASE_PATH,
    mode: 'page',
  })
  assert.match(page, /<meta name="viewport" content="width=device-width, initial-scale=1">/)
})
