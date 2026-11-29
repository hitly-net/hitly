/**
 * The HITLy settings markup, in one place.
 *
 * Two surfaces render from here (hitly-net/hitly#221):
 * - the in-app sheet the Connections card opens (a fragment injected into the Factory
 *   SPA, where Factory's own theme tokens are in effect);
 * - the standalone fallback page at {@link SETTINGS_BASE_PATH} (a full document, which
 *   therefore also carries the mirrored Factory tokens from `settings-theme.ts`).
 *
 * Everything visual is a Factory token with a mirrored literal fallback, so both
 * surfaces read as part of Factory rather than as a bolted-on admin page. Markup is
 * mobile-first: one column, full-width controls, and the connection list reflowing
 * from table rows to cards below 40rem — no horizontal scrolling at 360px.
 *
 * Secret safety: this module only ever receives {@link SettingsConnectionView}, the
 * secret-free projection. It has no access to a stored API key to leak.
 */

import {
  FACTORY_THEME_BOOTSTRAP_SCRIPT,
  FACTORY_THEME_FALLBACK_CSS,
  hitlyToken,
} from './settings-theme.ts'

/** Card/table label used in the UI. Keep in sync with the wordmark's `aria-label`. */
export const HITLY_BRAND_LABEL = 'HITLy'

/** Mirrors `HitlyWordmark` in `@hitly/ui` for the non-React surfaces. */
export function renderHitlyWordmark(): string {
  return `<span class="hitly-wordmark" role="img" aria-label="${HITLY_BRAND_LABEL}">HITL<sub class="hitly-brand-y" aria-hidden="true">y</sub></span>`
}

/** The wordmark sized to sit inside a label or a sentence. */
function inlineWordmark(): string {
  return `<span class="hitly-inline-wordmark">${renderHitlyWordmark()}</span>`
}

function token(name: string, fallback: string): string {
  return hitlyToken(name, fallback)
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function maskSecret(value: string): string {
  if (!value) return ''
  return `••••${value.slice(-4)}`
}

/** A connection as the settings UI sees it: display fields only, never a secret. */
export interface SettingsConnectionView {
  factoryProjectId: string
  factoryName: string | null
  source: 'saved' | 'env'
  hitlyBaseUrl: string
  hitlyProjectId: string
  apiKeyMasked: string
  signingSecretsConfigured: number
  gates: Record<string, boolean>
  lastCallbackAt: string | null
  lastError: string | null
}

/** Secret-free projection of a resolved connection, shared by the JSON API and the HTML. */
export function settingsConnectionView(conn: {
  source: 'saved' | 'env'
  factoryProjectId: string
  factoryName?: string
  config: { gates: Record<string, boolean> }
  status: {
    hitlyBaseUrl: string
    projectId: string
    hitlyApiKey: string
    webhookSigningSecrets: string[]
    lastCallbackAt?: string | null
    lastError?: string | null
  }
}): SettingsConnectionView {
  return {
    factoryProjectId: conn.factoryProjectId,
    factoryName: conn.factoryName ?? null,
    source: conn.source,
    hitlyBaseUrl: conn.status.hitlyBaseUrl,
    hitlyProjectId: conn.status.projectId,
    apiKeyMasked: maskSecret(conn.status.hitlyApiKey),
    signingSecretsConfigured: conn.status.webhookSigningSecrets.length,
    gates: conn.config.gates,
    lastCallbackAt: conn.status.lastCallbackAt ?? null,
    lastError: conn.status.lastError ?? null,
  }
}

export interface SettingsRenderOptions {
  connections: SettingsConnectionView[]
  orgProjects: Array<{ id: string; name?: string }>
  envFallbackActive: boolean
  /** Preselects the factory in the connect form (`?factoryProjectId=`). */
  selectedFactoryProjectId?: string
  /** Plugin settings base, used for the static asset and JSON endpoints. */
  basePath: string
  /** `page` adds the header with the back link; `panel` is sheet content only. */
  mode?: 'page' | 'panel'
}

// ---------------------------------------------------------------------------
// pieces
// ---------------------------------------------------------------------------

const PILL_LABELS: Record<'connected' | 'env fallback' | 'not connected', string> = {
  connected: 'Connected',
  'env fallback': 'Env fallback',
  'not connected': 'Not connected',
}

/** Status pill. `data-hitly-status` carries the machine status from the card registry. */
function pill(status: 'connected' | 'env fallback' | 'not connected'): string {
  return `<span class="hitly-pill" data-hitly-status="${escapeHtml(status)}">${escapeHtml(PILL_LABELS[status])}</span>`
}

function gateSummary(gates: Record<string, boolean>): string {
  return Object.entries(gates)
    .filter(([, on]) => on)
    .map(([gate]) => gate)
    .join(', ') || 'none'
}

/**
 * One connection as a row. Every cell carries the column label so the same markup can
 * present as a card with label/value pairs on narrow screens.
 */
export function renderSettingsRow(conn: SettingsConnectionView): string {
  const name = conn.factoryName ? `${escapeHtml(conn.factoryName)} (${escapeHtml(conn.factoryProjectId)})` : escapeHtml(conn.factoryProjectId)
  const status = conn.source === 'env' ? 'env fallback' : 'connected'
  const error = conn.lastError ? `<span class="hitly-error">${escapeHtml(conn.lastError)}</span>` : ''
  const callback = conn.lastCallbackAt ? escapeHtml(conn.lastCallbackAt) : '—'
  const hitly = `${escapeHtml(conn.hitlyBaseUrl)}<br><small class="hitly-meta">project ${escapeHtml(conn.hitlyProjectId)} · key ${escapeHtml(conn.apiKeyMasked)} · ${conn.signingSecretsConfigured} signing secret${conn.signingSecretsConfigured === 1 ? '' : 's'}</small>`
  return `<tr data-hitly-row="${escapeHtml(conn.factoryProjectId)}">
<td data-hitly-label="Factory"><span class="hitly-row-title">${name}</span></td>
<td data-hitly-label="Status">${pill(status)}</td>
<td data-hitly-label="HITLy" data-hitly-brand-label="true" class="hitly-url"><span class="hitly-cell-brand">${renderHitlyWordmark()}</span>${hitly}</td>
<td data-hitly-label="Gates">${escapeHtml(gateSummary(conn.gates))}</td>
<td data-hitly-label="Last callback">${callback}${error ? `<br>${error}` : ''}</td>
<td data-hitly-label="Actions" class="hitly-row-actions">
<button type="button" data-hitly-action="test" data-fpid="${escapeHtml(conn.factoryProjectId)}" class="hitly-btn hitly-btn-ghost">Test</button>
<button type="button" data-hitly-action="disconnect" data-fpid="${escapeHtml(conn.factoryProjectId)}" class="hitly-btn hitly-btn-danger">Disconnect</button>
</td>
</tr>`
}

function renderConnectionList(options: SettingsRenderOptions): string {
  const rows = options.connections.length
    ? options.connections.map(renderSettingsRow).join('\n')
    : `<tr class="hitly-empty-row"><td colspan="6" data-hitly-label="Connections">${renderHitlyWordmark()} connections will appear here once a factory is connected.</td></tr>`
  return `<table class="hitly-table" data-hitly-connections>
<thead><tr><th scope="col">Factory</th><th scope="col">Status</th><th scope="col">${renderHitlyWordmark()}</th><th scope="col">Gates</th><th scope="col">Last callback</th><th scope="col"><span class="hitly-sr-only">Actions</span></th></tr></thead>
<tbody>
${rows}
</tbody></table>`
}

function renderConnectForm(options: SettingsRenderOptions): string {
  const projectOptions = options.orgProjects.length
    ? options.orgProjects
        .map((project) => {
          const selected = project.id === options.selectedFactoryProjectId ? ' selected' : ''
          return `<option value="${escapeHtml(project.id)}"${selected}>${escapeHtml(project.name ?? project.id)}</option>`
        })
        .join('')
    : '<option value="">enter factory project id manually</option>'
  const prefilled = options.selectedFactoryProjectId ? ` value="${escapeHtml(options.selectedFactoryProjectId)}"` : ''
  return `<h2 class="hitly-panel-title" id="hitly-connect-title">Add or update a connection</h2>
<form data-hitly-form id="connect" aria-labelledby="hitly-connect-title">
<p class="hitly-field"><label for="hitly-factory-project">Factory project</label>
<select id="hitly-factory-project" name="factoryProjectId">${projectOptions}</select></p>
<p class="hitly-field"><label for="hitly-factory-project-text">Factory project id<span class="hitly-hint"> (if not listed)</span></label>
<input id="hitly-factory-project-text" name="factoryProjectIdText" placeholder="factory project id"${prefilled} autocomplete="off"></p>
<p class="hitly-field"><label for="hitly-base-url">${inlineWordmark()} URL</label>
<input id="hitly-base-url" name="hitlyBaseUrl" type="url" placeholder="https://hitly.example.com" required autocomplete="off"></p>
<p class="hitly-field"><label for="hitly-api-key">API key</label>
<input id="hitly-api-key" name="hitlyApiKey" type="password" placeholder="write-only, stored masked" required autocomplete="off"></p>
<p class="hitly-field"><label for="hitly-project-id">${inlineWordmark()} project id</label>
<input id="hitly-project-id" name="projectId" required autocomplete="off"></p>
<p class="hitly-field"><label for="hitly-signing-secret">Webhook signing secret</label>
<input id="hitly-signing-secret" name="webhookSigningSecret" type="password" placeholder="write-only, stored masked" required autocomplete="off"></p>
<button type="submit" class="hitly-btn hitly-btn-primary hitly-btn-block">Save connection</button>
</form>`
}

function renderResultRegion(): string {
  return `<div class="hitly-panel hitly-result-panel">
<h2 class="hitly-panel-title">Result</h2>
<pre data-hitly-result role="status" aria-live="polite" class="hitly-result">Save, test, or disconnect a connection to see the outcome here.</pre>
</div>`
}

// ---------------------------------------------------------------------------
// surfaces
// ---------------------------------------------------------------------------

/** The settings content shared by the page and the sheet: list, form, result. */
export function renderSettingsBody(options: SettingsRenderOptions): string {
  const fallbackNote = options.envFallbackActive
    ? `<p class="hitly-note" data-hitly-note="env-fallback">${pill('env fallback')} Environment fallback is active for factories without a saved connection.</p>`
    : ''
  return `<section class="hitly-panel hitly-list-panel" aria-label="Connections">
<h2 class="hitly-panel-title">Connections</h2>
${fallbackNote}
${renderConnectionList(options)}
</section>
<section class="hitly-panel" aria-labelledby="hitly-connect-title">
${renderConnectForm(options)}
</section>
${renderResultRegion()}`
}

/**
 * The settings stylesheet.
 *
 * Mobile-first, and every visual property is a Factory token with the mirrored
 * Factory literal as fallback, so the same sheet looks right inside the patched SPA
 * and on the standalone page. Form controls are full-width and never carry a fixed
 * pixel width, which is what keeps 360px free of horizontal scroll.
 */
export function renderSettingsCss(): string {
  const surface = token('--card', 'oklch(19.13% 0 0)')
  const page = token('--background-2', 'oklch(15.91% 0 0)')
  const text = token('--foreground', 'oklch(98.51% 0 0)')
  const muted = token('--muted-foreground', 'oklch(65% 0 0)')
  const placeholder = token('--placeholder', 'oklch(52.08% 0 0)')
  const border = token('--border', 'oklch(100% 0 0 / 9%)')
  const field = token('--field', 'oklch(19.13% 0 0)')
  const fieldRim = token('--field-rim', 'oklch(100% 0 0 / 5%)')
  const fieldRimFocus = token('--field-rim-focus', 'oklch(100% 0 0 / 40%)')
  const radiusMd = token('--radius-md', '6px')
  const radiusLg = token('--radius-lg', '10px')
  const radiusSm = token('--radius-sm', '4px')
  const bodyFont = token('--font-body', 'system-ui, ui-sans-serif, sans-serif')
  const displayFont = token('--font-display', 'system-ui, ui-sans-serif, sans-serif')
  const monoFont = token('--font-mono', 'ui-monospace, sfmono-regular, menlo, monospace')
  const textBody = token('--text-body', '.875rem')
  const textLabel = token('--text-label', '.8125rem')
  const textCardTitle = token('--text-card-title', '.8125rem')

  return `/* HITLy settings — Factory-themed, mobile-first. */
.hitly-settings{box-sizing:border-box;display:flex;flex-direction:column;gap:.75rem;width:100%;max-width:64rem;font-family:${bodyFont};font-size:${textBody};line-height:1.45;color:${text}}
.hitly-settings *,.hitly-settings *::before,.hitly-settings *::after{box-sizing:border-box}
.hitly-header{display:flex;flex-direction:column;gap:.25rem}
.hitly-back{align-self:flex-start;display:inline-flex;align-items:center;gap:.35rem;color:${muted};font-size:${textLabel};text-decoration:none;border-radius:${radiusSm}}
.hitly-back:hover,.hitly-back:focus-visible{color:${text};text-decoration:underline}
.hitly-title{margin:0;font-family:${displayFont};font-size:1.25rem;font-weight:600;letter-spacing:-.015em}
.hitly-subtitle{margin:0;color:${muted}}
.hitly-wordmark{font-weight:600;letter-spacing:-.01em}
.hitly-brand-y{font-style:italic;font-size:.65em;line-height:0}
.hitly-panel{min-width:0;border:1px solid ${border};border-radius:${radiusLg};background:${surface};padding:.75rem}
.hitly-panel-title{margin:0 0 .5rem;font-family:${displayFont};font-size:${textCardTitle};font-weight:600;letter-spacing:.01em;color:${muted}}
.hitly-note{display:flex;flex-wrap:wrap;align-items:center;gap:.45rem;margin:0 0 .6rem;color:${muted}}
.hitly-hint{color:${placeholder};font-weight:400}
.hitly-pill{display:inline-block;padding:.05rem .5rem;border:1px solid ${border};border-radius:${radiusSm};font-size:.75rem;font-weight:500;white-space:nowrap}
.hitly-pill[data-hitly-status="connected"]{background:${token('--success-subtle', 'oklch(23% .03 150)')};color:${token('--success-subtle-foreground', 'oklch(97% .015 150)')};border-color:${token('--success-edge', 'oklch(47% .129 150)')}}
.hitly-pill[data-hitly-status="env fallback"]{background:${token('--warning-subtle', 'oklch(23% .026 48)')};color:${token('--warning-subtle-foreground', 'oklch(97.5% .03 95)')};border-color:${token('--warning-edge', 'oklch(50% .12 54)')}}
.hitly-pill[data-hitly-status="not connected"]{background:${token('--muted', 'oklch(21.78% 0 0)')};color:${muted}}
.hitly-table{width:100%;max-width:100%;border-collapse:collapse;table-layout:auto}
.hitly-table th,.hitly-table td{min-width:0;padding:.45rem .55rem;text-align:left;vertical-align:top;border-bottom:1px solid ${border};overflow-wrap:anywhere}
.hitly-table thead th{font-size:${textLabel};font-weight:500;color:${muted};white-space:nowrap}
.hitly-table tbody tr:last-child td{border-bottom:0}
.hitly-row-title{font-weight:600}
.hitly-meta{display:block;color:${muted};font-family:${monoFont};font-size:.75rem;overflow-wrap:anywhere}
.hitly-url{font-family:${monoFont};font-size:.8125rem}
.hitly-error{color:${token('--destructive-indicator', 'oklch(63% .22 24)')};font-size:.8125rem}
.hitly-empty-row td{color:${muted}}
.hitly-row-actions{white-space:nowrap}
.hitly-field{display:flex;flex-direction:column;gap:.25rem;margin:0 0 .6rem}
.hitly-field label{font-size:${textLabel};font-weight:500;color:${muted}}
.hitly-field input,.hitly-field select{width:100%;max-width:100%;min-width:0;padding:.4rem .55rem;border:1px solid ${fieldRim};border-radius:${radiusMd};background:${field};color:${text};font:inherit;font-size:${textBody}}
.hitly-field input::placeholder{color:${placeholder}}
.hitly-field input:focus-visible,.hitly-field select:focus-visible{outline:none;border-color:${fieldRimFocus}}
.hitly-btn{max-width:100%;padding:.35rem .7rem;border:1px solid ${fieldRim};border-radius:${radiusMd};background:${field};color:${text};font:inherit;font-size:${textBody};font-weight:500;cursor:pointer}
.hitly-btn:focus-visible{outline:none;border-color:${fieldRimFocus}}
.hitly-btn:hover{border-color:${fieldRimFocus}}
.hitly-btn-primary{border-color:${token('--info-indicator', 'oklch(70% .157 260)')};background:${token('--info-subtle', 'oklch(23% .045 260)')};color:${token('--info-subtle-foreground', 'oklch(97% .012 260)')}}
.hitly-btn-danger{border-color:${token('--destructive-edge', 'oklch(45% .092 24)')};background:${token('--destructive-subtle', 'oklch(24% .07 24)')};color:${token('--destructive-subtle-foreground', 'oklch(97% .013 24)')}}
.hitly-btn-ghost{background:transparent}
.hitly-btn[disabled]{opacity:.55;cursor:progress}
.hitly-result-panel{background:${page}}
.hitly-result{margin:0;max-width:100%;overflow:auto;font-family:${monoFont};font-size:.8125rem;white-space:pre-wrap;color:${muted}}
.hitly-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.hitly-cell-brand{display:none}
.hitly-inline-wordmark{display:inline}
@media (max-width:40rem){
.hitly-panel{padding:.6rem .65rem}
.hitly-row-actions{white-space:normal}
.hitly-row-actions .hitly-btn{width:100%;margin-top:.3rem}
.hitly-btn-block{width:100%}
.hitly-table thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.hitly-table,.hitly-table tbody,.hitly-table tr,.hitly-table td{display:block;width:100%;max-width:100%}
.hitly-table tbody tr{margin-bottom:.5rem;padding:.35rem .1rem;border:1px solid ${border};border-radius:${radiusLg}}
.hitly-table tbody tr:last-child{margin-bottom:0}
.hitly-table td{display:flex;flex-wrap:wrap;justify-content:space-between;gap:.25rem .75rem;padding:.2rem .5rem;border-bottom:0}
.hitly-table td::before{content:attr(data-hitly-label);font-size:${textLabel};font-weight:500;color:${muted}}
.hitly-table td[data-hitly-brand-label]::before{content:none}
.hitly-cell-brand{display:block;flex:0 0 100%}
`
}

/**
 * The sheet fragment: the stylesheet plus the body, no document shell, no script. The
 * Factory boot script injects this into a dialog it owns and attaches the client script
 * itself (scripts inserted via `innerHTML` never execute).
 */
/**
 * Page canvas for the standalone document only. Inside the patched SPA the shell
 * paints the background; standalone the page has to paint its own, or dark mode
 * would render near-white text on the browser's default white canvas.
 */
export function renderSettingsPageCss(): string {
  const page = token('--background-2', 'oklch(15.91% 0 0)')
  const text = token('--foreground', 'oklch(98.51% 0 0)')
  const bodyFont = token('--font-body', 'system-ui, ui-sans-serif, sans-serif')
  return `body{margin:0;padding:1rem;background:${page};color:${text};font-family:${bodyFont};-webkit-text-size-adjust:100%}
.hitly-settings{margin:0 auto}
@media (min-width:40rem){body{padding:2rem}}`
}

export function renderSettingsFragment(options: SettingsRenderOptions): string {
  return `<style>${renderSettingsCss()}</style>
<div class="hitly-settings" data-hitly-settings data-hitly-mode="panel" data-hitly-base-path="${escapeHtml(options.basePath)}">
${renderSettingsBody({ ...options, mode: 'panel' })}
</div>`
}

/** The standalone document, including the mirrored Factory theme. */
export function renderSettingsDocument(options: SettingsRenderOptions): string {
  const head = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${HITLY_BRAND_LABEL} Connections</title>
<script>${FACTORY_THEME_BOOTSTRAP_SCRIPT}</script>
<style>${FACTORY_THEME_FALLBACK_CSS}</style>
<style>${renderSettingsCss()}</style>
<style>${renderSettingsPageCss()}</style>`
  const backHref = options.selectedFactoryProjectId
    ? `/factories/${escapeHtml(options.selectedFactoryProjectId)}/settings/connections`
    : '/factories'
  const header = `<header class="hitly-header">
<a class="hitly-back" href="${backHref}">← Factory Settings → Connections</a>
<h1 class="hitly-title">${renderHitlyWordmark()} connections</h1>
<p class="hitly-subtitle">Human-in-the-loop gates for planning, review, and questions.</p>
</header>`
  return `<!doctype html>
<html lang="en"><head>${head}</head><body>
<main class="hitly-settings" data-hitly-settings data-hitly-mode="page" data-hitly-base-path="${escapeHtml(options.basePath)}">
${header}
${renderSettingsBody({ ...options, mode: 'page' })}
</main>
<script src="${escapeHtml(options.basePath)}/settings-app.js"></script>
</body></html>`
}
