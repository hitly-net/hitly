/**
 * The DOM bootstrap injected into the built Factory SPA by
 * scripts/patch-factory-ui.mjs (hitly-net/hitly#218, #220, #221).
 *
 * Upstream Factory has no plugin slot on Settings → Connections, so instead of
 * editing minified React chunks this bootstrap is loaded as a normal module
 * from the plugin's own route (`…/settings/cards/boot.js`, under `/web`, which the
 * SPA fallback never shadows). It watches the SPA for the Connections screen
 * and renders one settings row per registered connection plugin.
 *
 * Where it mounts (hitly-net/hitly#220): Factory 0.30.0 wraps a settings page in
 * `[data-slot="settings-layout"]`, whose title row is `[data-slot="settings-page-header"]`
 * and whose sections live in `[data-slot="settings-layout-content"]`
 * (`grid … gap-7`). That content slot is the only place a section gets the native
 * vertical rhythm, so the card region is mounted as its first child — above
 * `Connected accounts`. It is never inserted next to the page title `h1`: that
 * `h1` sits in a non-wrapping flex row, where an injected block is squeezed out
 * of view, which is exactly how the card went missing on 0.30.0.
 *
 * How it looks: the row mimics Factory's own settings item — section header with
 * a scope pill, one row container with hairline separators, an icon tile, title
 * and one-line description, a status pill and an outlined action button. It does
 * *not* copy Factory's Tailwind utility class strings: that CSS is generated at
 * build time from the chunks Factory ships, so a class Factory never emits would
 * silently not exist. Instead it mirrors the native geometry with its own scoped
 * rules on Factory's own design tokens (`--radius-xl`, `--card`, `--fill-subtle`,
 * `--control-sm`, the badge families…), which gives light/dark parity for free.
 *
 * Rules this code must keep:
 * - plain browser JavaScript, no imports, no framework — it runs inside a
 *   third-party SPA it does not own;
 * - never throw out of the observer and never break the host page; every
 *   failure is a `console.warn`;
 * - render only server-approved, secret-free strings, and only via
 *   `textContent` — the card data is untrusted input to this DOM. The one
 *   exception is the settings sheet, which injects the markup served by this
 *   plugin's own org-admin-gated `…/settings/panel` endpoint (see
 *   settings-ui.ts); nothing derived from card data ever reaches `innerHTML`;
 * - stay a no-op when the Connections screen (or its mount) is not found, so
 *   a Factory version drift degrades to "no cards", never to a broken page.
 */

import { hitlyToken } from './settings-theme.ts'

export interface ConnectionsBootConfig {
  /** Plugin settings base, e.g. `/web/integrations/hitly/settings`. */
  basePath: string
  /** Selector candidates used to find the Connections screen anchor. First match wins. */
  anchorSelectors?: string[]
  /** Text patterns matched against headings when no selector matches. */
  anchorTexts?: string[]
  /** Observer tick while the page is still mounting (ms). */
  pollMs?: number
  /** Stop watching after this long if the screen never appears (ms). */
  maxWaitMs?: number
}

export const DEFAULT_ANCHOR_SELECTORS = [
  'main [data-testid="connections-settings"]',
  '[data-testid="connections"]',
  '[data-test="connections"]',
  'main [data-connections]',
]

export const DEFAULT_ANCHOR_TEXTS = ['Connections', 'Integrations']

/** Operator escape hatch: one extra selector tried before the built-in anchors. */
export const ANCHOR_ENV_VAR = 'HITLY_CONNECTION_CARDS_ANCHOR'

/** Factory 0.30.0 settings slots: the section area we mount in, the header we mount after. */
export const SETTINGS_CONTENT_SELECTOR = '[data-slot="settings-layout-content"]'
export const SETTINGS_HEADER_SELECTOR = '[data-slot="settings-page-header"]'

function hostEnv(): Record<string, string | undefined> {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  return proc?.env ?? {}
}

/** The anchor selectors to bake into the bootstrap, with the operator's override first. */
export function anchorSelectorsWithEnv(
  env: Record<string, string | undefined> = hostEnv(),
  defaults: string[] = DEFAULT_ANCHOR_SELECTORS,
): string[] {
  const extra = (env[ANCHOR_ENV_VAR] ?? '').trim()
  return extra ? [extra, ...defaults] : [...defaults]
}

/** Route the patch script tag points at; the plugin serves it under `/web` so the SPA fallback never wins. */
export const BOOT_SCRIPT_PATH = '/web/integrations/hitly/settings/cards/boot.js'

const CONTAINER_ID = 'hitly-connection-cards'
const SECTION_TITLE = 'Integrations'

/**
 * The HITLy mark: the product favicon (a light `H` with a blue check on a dark
 * tile), reduced to its two paths. Drawn as an inline SVG in the row's icon
 * tile so it reads as a provider logo the way Slack's does, instead of an emoji.
 */
const HITLY_MARK_PATHS = [
  { d: 'M88,56 L168,56 L168,216 L328,216 L328,56 L408,56 L408,456 L328,456 L328,296 L168,296 L168,456 L88,456 Z', fill: '#fafafa' },
  { d: 'M318 372 L362 416 L448 308', stroke: '#2563eb', strokeWidth: 52 },
]

/** The card id (and name) that own the mark; any other card keeps its server glyph. */
const HITLY_CARD_ID = 'hitly'

/**
 * Render the bootstrap as a self-contained classic script. `config` is
 * embedded with JSON.stringify, so no user-supplied text reaches the source.
 */
export function renderConnectionsBootScript(config: ConnectionsBootConfig): string {
  const options = {
    basePath: config.basePath,
    anchorSelectors: config.anchorSelectors ?? DEFAULT_ANCHOR_SELECTORS,
    anchorTexts: config.anchorTexts ?? DEFAULT_ANCHOR_TEXTS,
    pollMs: config.pollMs ?? 250,
    maxWaitMs: config.maxWaitMs ?? 15000,
  }
  return `(function () {
  'use strict';
  if (globalThis.__HITLY_FACTORY_UI_PATCH__ === false) return;
  if (globalThis.__HITLY_CONNECTIONS_BOOTED__) return;
  globalThis.__HITLY_CONNECTIONS_BOOTED__ = true;
  var OPT = ${JSON.stringify(options)};
  var CONTAINER_ID = ${JSON.stringify(CONTAINER_ID)};
  var TITLE_ID = CONTAINER_ID + '-title';
  var CHANGED_EVENT = 'hitly-settings-changed';
  var CONTENT_SELECTOR = ${JSON.stringify(SETTINGS_CONTENT_SELECTOR)};
  var HEADER_SELECTOR = ${JSON.stringify(SETTINGS_HEADER_SELECTOR)};
  var BRAND = 'HITLy';
  var HITLY_ID = ${JSON.stringify(HITLY_CARD_ID)};
  var MARK_PATHS = ${JSON.stringify(HITLY_MARK_PATHS)};
  var SECTION_TITLE = ${JSON.stringify(SECTION_TITLE)};
  var SCOPE_LABELS = { personal: 'Personal', factory: 'Factory-wide', org: 'Org-wide', deployment: 'Deployment-wide' };
  function warn() {
    try { (console.warn || function () {}).apply(console, arguments); } catch (e) { /* ignore */ }
  }
  function el(tag, className) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }
  function text(node, value) {
    node.textContent = value == null ? '' : String(value);
    return node;
  }
  // An element the SPA has but is not showing is no place to mount: Factory
  // keeps other screens' trees mounted, and a block inside a hidden subtree is
  // invisible by definition. Offsets and client rects are useless here (a
  // detached or mid-mount subtree measures zero even when it is about to show),
  // so this asks only whether the node or an ancestor hides it.
  function isHidden(node) {
    for (var n = node; n && n.nodeType === 1 && n !== document.body; n = n.parentElement) {
      if (n.hidden || n.hasAttribute('hidden')) return true;
      if (n.getAttribute('aria-hidden') === 'true') return true;
      var inline = n.getAttribute('style') || '';
      if (/display\\s*:\\s*none/i.test(inline) || /visibility\\s*:\\s*hidden/i.test(inline)) return true;
      try {
        var computed = globalThis.getComputedStyle ? globalThis.getComputedStyle(n) : null;
        if (computed && (computed.display === 'none' || computed.visibility === 'hidden')) return true;
      } catch (e) { /* a node the host is mid-swapping has no style yet */ }
    }
    return false;
  }
  function firstVisible(selector) {
    var found = [];
    try { found = document.querySelectorAll(selector); } catch (e) { warn('hitly connections: bad selector', selector, e); return null; }
    for (var i = 0; i < found.length; i++) {
      if (!isHidden(found[i])) return found[i];
    }
    return null;
  }
  function anyVisible(selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var hit = firstVisible(selectors[i]);
      if (hit) return hit;
    }
    return null;
  }
  function headingMatches(el) {
    var text = (el.textContent || '').trim().toLowerCase();
    for (var i = 0; i < OPT.anchorTexts.length; i++) {
      if (text === OPT.anchorTexts[i].toLowerCase()) return true;
    }
    return false;
  }
  /** True when the node lives inside the settings layout, whose title row is a non-wrapping flex row. */
  function inSettingsLayout(node) {
    if (!node || typeof node.closest !== 'function') return false;
    try {
      return !!(node.closest('[data-slot="settings-layout"]') || node.closest(HEADER_SELECTOR));
    } catch (e) { return false; }
  }
  /** A heading-only page, or a legacy anchor, is still a fine anchor: mount beside it. */
  function findAnchor() {
    if (!document.body) return null;
    try {
      var anchored = anyVisible(OPT.anchorSelectors);
      if (anchored) return anchored;
      var headings = document.querySelectorAll('h1, h2, h3');
      for (var j = 0; j < headings.length; j++) {
        var heading = headings[j];
        if (!headingMatches(heading) || isHidden(heading) || inSettingsLayout(heading)) continue;
        return heading;
      }
    } catch (e) { warn('hitly connections: anchor lookup failed', e); }
    return null;
  }
  // The mount, in priority order: the operator's own anchor, then the 0.30.0
  // section area (native gap-7 rhythm, above Connected accounts), then just
  // below the page header. A heading inside the settings layout is never used
  // as an anchor, because inserting next to it puts the card inside the title
  // row's flex box, where it is clipped out of view.
  function findMount() {
    if (!document.body) return null;
    try {
      var operatorAnchor = anyVisible(OPT.anchorSelectors);
      if (operatorAnchor && operatorAnchor !== firstVisible(CONTENT_SELECTOR)) {
        return { container: operatorAnchor.parentElement || document.body, before: operatorAnchor.nextSibling };
      }
      var content = firstVisible(CONTENT_SELECTOR);
      // The section area is the native place for a section, and the native
      // rhythm comes from its grid gap — so the card region goes first in it.
      if (content) return { container: content, before: content.firstChild, first: true };
      var header = firstVisible(HEADER_SELECTOR);
      if (header && header.parentElement) return { container: header.parentElement, before: header.nextSibling };
      var anchor = findAnchor();
      if (anchor && anchor.parentElement) return { container: anchor.parentElement, before: anchor.nextSibling };
    } catch (e) { warn('hitly connections: mount lookup failed', e); }
    return null;
  }
  // The factory the open Factory settings page belongs to (/factories/<id>/settings/…).
  // It scopes the cards query and the section's scope pill; it is never presented
  // as the HITLy project id, which the server reports separately per card.
  function factoryProjectId() {
    try {
      var match = String(globalThis.location ? globalThis.location.pathname || '' : '')
        .match(/^\\/factories\\/([^\\/?#]+)/);
      return match ? decodeURIComponent(match[1]) : '';
    } catch (e) { return ''; }
  }
  function hostLabel(value) {
    var raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    return raw.replace(/^[a-z][a-z0-9+.-]*:\\/\\//i, '').replace(/\\/+$/, '');
  }
  // The row stays a one-line settings row: the host and a short project id, with
  // the full id (and the connection target) left to the settings page and the tooltip.
  function shortId(value) {
    var raw = String(value == null ? '' : value).trim();
    if (raw.length <= 13) return raw;
    return raw.slice(0, 8) + '\\u2026' + raw.slice(-4);
  }
  // What the row says, from the fields the server actually sends: the
  // integration's host and a short id for the workspace there. The Factory
  // route id in the URL is *not* one of these — it identifies the factory, not
  // the HITLy project — so it never appears here.
  function cardDetail(card) {
    var parts = [];
    var host = hostLabel(card.baseUrl);
    if (host) parts.push(host);
    if (card.projectId) parts.push(shortId(card.projectId));
    return parts.join(' \\u00B7 ');
  }
  function cardTooltip(card) {
    var parts = [];
    if (card.description) parts.push(String(card.description));
    if (cardDetail(card)) {
      if (card.baseUrl) parts.push(String(card.baseUrl));
      if (card.projectId) parts.push('project ' + String(card.projectId));
    } else if (card.detail) {
      // Cards without a structured identity describe themselves in one line;
      // the tooltip is where that line still shows.
      parts.push(String(card.detail));
    }
    if (card.lastError) parts.push('last error: ' + String(card.lastError));
    return parts.join(' \\u00B7 ');
  }
  function statusClass(status) {
    return 'hitly-pill hitly-card-status hitly-card-status-' + String(status || 'error').replace(/[^a-z0-9-]/g, '-');
  }
  // The house wordmark: HITL with a subscript italic y, mirroring the React
  // HitlyWordmark in @hitly/ui. Built from nodes (never markup), and appended
  // as its own span so it never overwrites the host element's own role.
  function appendWordmark(parent, label) {
    var mark = el('span', 'hitly-brand');
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', label);
    mark.appendChild(document.createTextNode(label.slice(0, -1)));
    var sub = el('sub', 'hitly-brand-y');
    sub.setAttribute('aria-hidden', 'true');
    text(sub, label.slice(-1));
    mark.appendChild(sub);
    parent.appendChild(mark);
  }
  var SVG_NS = 'http://www.w3.org/2000/svg';
  // Built with createElementNS rather than markup: the only HTML sink in this
  // script stays the trusted panel fragment.
  function appendMark(tile) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 512 512');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    for (var i = 0; i < MARK_PATHS.length; i++) {
      var spec = MARK_PATHS[i];
      var path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', spec.d);
      if (spec.fill) path.setAttribute('fill', spec.fill);
      if (spec.stroke) {
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', spec.stroke);
        path.setAttribute('stroke-width', String(spec.strokeWidth));
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
      }
      svg.appendChild(path);
    }
    tile.appendChild(svg);
  }
  function pill(className, label) {
    var node = el('span', 'hitly-pill ' + className);
    return text(node, label);
  }
  function buildSection() {
    var section = el('section', 'hitly-connection-section');
    section.id = CONTAINER_ID;
    // The public hook for operator CSS, as before, plus the native slot names
    // so Factory's own section styling reaches the parts that match.
    section.setAttribute('data-hitly-connection-cards', 'true');
    section.setAttribute('aria-labelledby', TITLE_ID);
    var header = el('header', 'hitly-section-header');
    var titleRow = el('div', 'hitly-section-title-row');
    var title = text(el('h2', 'hitly-section-title'), SECTION_TITLE);
    title.id = TITLE_ID;
    titleRow.appendChild(title);
    var projectId = factoryProjectId();
    titleRow.appendChild(pill('hitly-pill-scope', SCOPE_LABELS[projectId ? 'factory' : 'org']));
    header.appendChild(titleRow);
    var list = el('div', 'hitly-card-container');
    list.setAttribute('data-slot', 'settings-container');
    list.setAttribute('data-hitly-card-list', '');
    section.appendChild(header);
    section.appendChild(list);
    return section;
  }
  function buildCard(card) {
    var row = el('div', 'hitly-card');
    row.setAttribute('data-slot', 'settings-item');
    var isHitly = String(card.id || '') === HITLY_ID || String(card.name || '') === BRAND;
    var tile = el('span', 'hitly-card-icon');
    tile.setAttribute('data-slot', 'settings-item-icon');
    if (isHitly) appendMark(tile);
    else text(tile, card.icon || '\\u25CF');
    row.appendChild(tile);
    var main = el('div', 'hitly-card-main');
    var name = el('div', 'hitly-card-name');
    if (String(card.name || '') === BRAND) appendWordmark(name, BRAND);
    else text(name, card.name || card.id);
    var shown = cardDetail(card);
    var detail = text(el('div', 'hitly-card-desc'), shown || card.detail || card.description || '');
    main.appendChild(name);
    main.appendChild(detail);
    row.appendChild(main);
    var actions = el('div', 'hitly-card-actions');
    var status = el('span', statusClass(card.status));
    text(status, card.label || card.status || 'Unknown');
    var tooltip = cardTooltip(card);
    if (tooltip) status.setAttribute('title', tooltip);
    actions.appendChild(status);
    if (card.settingsPath) {
      var button = el('button', 'hitly-card-settings hitly-action');
      button.setAttribute('type', 'button');
      text(button, 'Open settings');
      button.setAttribute('data-hitly-open-settings', '');
      button.setAttribute('data-settings-href', String(card.settingsPath));
      button.addEventListener('click', function () { openSheet(card.settingsPath, button); });
      actions.appendChild(button);
    }
    row.appendChild(actions);
    if (card.status === 'error' && card.lastError) {
      row.appendChild(text(el('div', 'hitly-card-error'), card.lastError));
    }
    return row;
  }
  var lastSignature = '';
  /**
   * What the rendered rows say, in order. The host page is watched with a
   * MutationObserver, and a repaint is itself a mutation, so a render that
   * changes nothing must also *do* nothing — otherwise the observer keeps
   * firing itself forever.
   */
  function signature(cards) {
    var parts = [];
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i] || {};
      parts.push([card.id, card.name, card.icon, card.status, card.label, cardDetail(card), card.detail,
        card.description, card.settingsPath, card.lastError].join('|'));
    }
    return parts.join(';');
  }
  function render(cards) {
    var mount = findMount();
    if (!mount) return false;
    var section = document.getElementById(CONTAINER_ID);
    if (section && section.parentElement !== mount.container) {
      // The SPA re-rendered (or moved) the settings content: adopt the new mount.
      if (section.parentElement) section.parentElement.removeChild(section);
      section = null;
    }
    var placed = false;
    if (!section) {
      section = buildSection();
      mount.container.insertBefore(section, mount.before || null);
      placed = true;
    } else if (mount.first && mount.container.firstChild !== section) {
      // Stay the first section in the content area: the SPA can re-append its
      // own sections above an injected node while leaving the node itself alone.
      mount.container.insertBefore(section, mount.container.firstChild);
      placed = true;
    }
    var list = section.querySelector('[data-hitly-card-list]');
    if (!list) return false;
    var next = signature(cards);
    if (!placed && next === lastSignature && list.childElementCount === cards.length) return true;
    lastSignature = next;
    list.textContent = '';
    for (var i = 0; i < cards.length; i++) list.appendChild(buildCard(cards[i]));
    return true;
  }
  var sheet = null;
  function onSheetKeydown(event) {
    if (event.key === 'Escape') closeSheet();
  }
  function closeSheet() {
    if (!sheet) return;
    document.removeEventListener('keydown', onSheetKeydown, true);
    document.documentElement.removeAttribute('data-hitly-sheet-open');
    var restore = sheet.restore;
    sheet.host.remove();
    sheet = null;
    // Saving re-renders the cards in place, which can replace the button that
    // opened the sheet. Fall back to a trigger that is still on screen so focus
    // returns to the card region instead of the document body.
    if (restore && !restore.isConnected) restore = document.querySelector('.hitly-card-settings');
    if (restore && typeof restore.focus === 'function') { try { restore.focus(); } catch (e) { /* ignore */ } }
  }
  function openSheet(settingsPath, trigger) {
    var href = String(settingsPath);
    var url = OPT.basePath + '/panel';
    fetch(url, { credentials: 'include', headers: { accept: 'text/html' } })
      .then(function (response) {
        if (!response || !response.ok) throw new Error('panel ' + (response ? response.status : 'failed'));
        return response.text();
      })
      .then(function (markup) {
        closeSheet();
        var host = el('div', 'hitly-sheet-host');
        host.setAttribute('data-hitly-sheet', '');
        var backdrop = el('div', 'hitly-sheet-backdrop');
        var dialog = el('div', 'hitly-sheet');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'HITLy settings');
        var bar = el('div', 'hitly-sheet-bar');
        var title = el('span', 'hitly-sheet-title');
        appendWordmark(title, BRAND);
        var close = el('button', 'hitly-sheet-close');
        close.setAttribute('type', 'button');
        close.setAttribute('aria-label', 'Close settings');
        close.appendChild(document.createTextNode('\\u00D7'));
        close.addEventListener('click', closeSheet);
        bar.appendChild(title);
        bar.appendChild(close);
        var body = el('div', 'hitly-sheet-body');
        // The trusted settings fragment. This is the script's only markup sink,
        // fed by this plugin's own org-admin-gated endpoint (settings-ui.ts);
        // the scripts Factory's own CSP would block, so they are re-created as
        // elements, which is also the only way the page regains its interactivity.
        body.innerHTML = markup;
        var source = body.querySelectorAll('script');
        for (var i = 0; i < source.length; i++) {
          var script = source[i];
          var copy = el('script');
          if (script.src) copy.src = script.src;
          else copy.textContent = script.textContent || '';
          script.parentNode.replaceChild(copy, script);
        }
        dialog.appendChild(bar);
        dialog.appendChild(body);
        host.appendChild(backdrop);
        host.appendChild(dialog);
        // Scripts inserted via innerHTML never run, so the behaviour script is
        // attached as a real element once the fragment is in the document.
        var app = el('script');
        app.src = OPT.basePath + '/settings-app.js';
        dialog.appendChild(app);
        // Clicks outside the dialog — on the scrim or anywhere on the host that
        // the dialog does not cover — dismiss it.
        host.addEventListener('click', function (event) {
          if (event.target === host || event.target === backdrop) closeSheet();
        });
        document.body.appendChild(host);
        document.documentElement.setAttribute('data-hitly-sheet-open', 'true');
        sheet = { host: host, restore: trigger };
        document.addEventListener('keydown', onSheetKeydown, true);
        try { close.focus(); } catch (e) { /* ignore */ }
      })
      .catch(function (error) {
        warn('hitly connections: opening the settings sheet failed, falling back to the page', error);
        closeSheet();
        try { globalThis.location.assign(href); } catch (e) { warn('hitly connections: fallback navigation blocked', e); }
      });
  }
  // Mirrors the app-wide tokens the standalone settings page installs (see
  // settings-theme.ts) rather than trusting Factory's own stylesheet, so the
  // card does not depend on class names the SPA generates at build time.
  var STYLE_TEXT = [
    '#' + CONTAINER_ID + '{box-sizing:border-box;min-width:0;display:flex;flex-direction:column;gap:8px;scroll-margin-top:16px}',
    '#' + CONTAINER_ID + ' *{box-sizing:border-box}',
    '#' + CONTAINER_ID + ' .hitly-section-header{display:flex;flex-direction:column;gap:8px}',
    '#' + CONTAINER_ID + ' .hitly-section-title-row{display:flex;min-width:0;flex-wrap:wrap;align-items:center;gap:8px}',
    // The native section titles sit flush with the rows they head; the rows
    // themselves carry the container padding.
    '#' + CONTAINER_ID + ' .hitly-section-title{margin:0;font-family:${hitlyToken('--font-display', 'var(--font-sans)')};font-size:${hitlyToken('--text-subheading', '.875rem')};line-height:1.5;font-weight:500;color:${hitlyToken('--foreground', '#e9e9ec')};letter-spacing:-.01em}',
    '#' + CONTAINER_ID + ' .hitly-card-container{display:flex;flex-direction:column;min-width:0;border-radius:${hitlyToken('--radius-xl', '14px')};background:${hitlyToken('--card', hitlyToken('--background-3', '#1b1b1f'))};padding:0 14px}',
    // Native rows are separated by a hairline, not by visible borders per row.
    '#' + CONTAINER_ID + ' .hitly-card-container>.hitly-card:not(:first-child){border-top:1px solid ${hitlyToken('--border', 'rgba(255,255,255,0.09)')};border-radius:0}',
    '#' + CONTAINER_ID + ' .hitly-card{display:flex;min-width:0;flex-wrap:wrap;align-items:center;column-gap:12px;row-gap:8px;padding:13px 0}',
    '#' + CONTAINER_ID + ' .hitly-card-icon{display:flex;flex:none;align-items:center;justify-content:center;width:${hitlyToken('--spacing-avatar-md', '32px')};height:${hitlyToken('--spacing-avatar-md', '32px')};border-radius:${hitlyToken('--radius-lg', '10px')};background:${hitlyToken('--muted', hitlyToken('--background-2', '#141416'))};color:${hitlyToken('--muted-foreground', '#a1a1aa')};overflow:hidden;font-size:16px;line-height:1}',
    '#' + CONTAINER_ID + ' .hitly-card-icon svg{width:${hitlyToken('--spacing-icon-md', '18px')};height:${hitlyToken('--spacing-icon-md', '18px')};display:block}',
    '#' + CONTAINER_ID + ' .hitly-card-main{display:flex;min-width:0;flex:1 1 0;flex-direction:column;gap:1px}',
    '#' + CONTAINER_ID + ' .hitly-card-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:${hitlyToken('--font-display', 'var(--font-sans)')};font-size:${hitlyToken('--text-label', '.8125rem')};line-height:1.5;font-weight:500;color:${hitlyToken('--foreground', '#e9e9ec')}}',
    '#' + CONTAINER_ID + ' .hitly-card-desc{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:${hitlyToken('--text-caption', '.75rem')};line-height:1.5;color:${hitlyToken('--muted-foreground', '#a1a1aa')}}',
    '#' + CONTAINER_ID + ' .hitly-card-desc:empty{display:none}',
    '#' + CONTAINER_ID + ' .hitly-card-error{flex:1 0 100%;font-size:${hitlyToken('--text-caption', '.75rem')};color:${hitlyToken('--destructive', '#ef4444')}}',
    '#' + CONTAINER_ID + ' .hitly-card-actions{display:flex;min-width:0;flex:none;align-items:center;gap:8px}',
    // Pills follow Factory's badge scale: 20px tall, 10px side padding, caption
    // text, and the same token families the native scope and status pills use.
    '#' + CONTAINER_ID + ' .hitly-pill{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 10px;border-radius:9999px;font-size:${hitlyToken('--text-caption', '.75rem')};line-height:1;white-space:nowrap}',
    '#' + CONTAINER_ID + ' .hitly-pill-scope{background:${hitlyToken('--badge-blue-subtle', 'rgba(59,130,246,0.10)')};color:${hitlyToken('--badge-blue-foreground', '#8fc2ff')}}',
    '#' + CONTAINER_ID + ' .hitly-card-status{flex:none}',
    '#' + CONTAINER_ID + ' .hitly-card-status-connected{background:${hitlyToken('--badge-green-subtle', 'rgba(34,197,94,0.10)')};color:${hitlyToken('--badge-green-foreground', '#78c992')}}',
    '#' + CONTAINER_ID + ' .hitly-card-status-not-connected{background:${hitlyToken('--badge-neutral-subtle', 'rgba(255,255,255,0.06)')};color:${hitlyToken('--muted-foreground', '#a1a1aa')}}',
    '#' + CONTAINER_ID + ' .hitly-card-status-error{background:${hitlyToken('--badge-red-subtle', 'rgba(239,68,68,0.10)')};color:${hitlyToken('--badge-red-foreground', '#ffa4a0')}}',
    '#' + CONTAINER_ID + ' .hitly-card-status-loading{background:${hitlyToken('--badge-amber-subtle', 'rgba(245,158,11,0.10)')};color:${hitlyToken('--badge-amber-foreground', '#f5c469')}}',
    '#' + CONTAINER_ID + ' .hitly-card-status-env-fallback{background:${hitlyToken('--badge-blue-subtle', 'rgba(59,130,246,0.10)')};color:${hitlyToken('--badge-blue-foreground', '#8fc2ff')}}',
    // The outlined action, matching the native small button: control height,
    // the subtle fill, an .9em inset and the label type scale.
    '#' + CONTAINER_ID + ' .hitly-action{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:${hitlyToken('--spacing-control-sm', '1.75rem')};padding:0 .9em;border:1px solid ${hitlyToken('--surface-rim', hitlyToken('--border', 'rgba(255,255,255,0.12)'))};border-radius:${hitlyToken('--radius-md', '8px')};background:${hitlyToken('--fill-subtle', 'rgba(255,255,255,0.05)')};color:${hitlyToken('--foreground', '#e9e9ec')};font-family:inherit;font-size:${hitlyToken('--text-label', '.8125rem')};line-height:1;font-weight:500;cursor:pointer;white-space:nowrap}',
    '#' + CONTAINER_ID + ' .hitly-action:hover{background:${hitlyToken('--fill-subtle-hover', 'rgba(255,255,255,0.09)')}}',
    '#' + CONTAINER_ID + ' .hitly-action:focus-visible{outline:2px solid ${hitlyToken('--ring', 'rgba(90,140,255,0.5)')};outline-offset:2px}',
    // One line at phone width, with the action dropping below the text.
    '@media (max-width:40rem){#' + CONTAINER_ID + ' .hitly-card-actions{flex:1 0 100%;justify-self:start}}',
    // The house wordmark: HITL with a subscript italic y.
    '#' + CONTAINER_ID + ' .hitly-brand{font-family:${hitlyToken('--font-display', 'var(--font-sans)')};font-weight:600;letter-spacing:-.02em}',
    '#' + CONTAINER_ID + ' .hitly-brand-y{font-style:italic;font-size:.78em;line-height:0}',
  ].join('\\n');
  var STYLE_TEXT_SHEET = [
    'html[data-hitly-sheet-open]{overflow:hidden}',
    'html[data-hitly-sheet-open] body{overflow:hidden}',
    '.hitly-sheet-host{position:fixed;inset:0;z-index:2147483000;display:flex;justify-content:flex-end}',
    '.hitly-sheet-backdrop{position:fixed;inset:0;background:${hitlyToken('--scrim', 'rgba(0,0,0,0.55)')}}',
    '.hitly-sheet{position:relative;display:flex;flex-direction:column;width:100%;max-width:38rem;height:100%;background:${hitlyToken('--background-2', '#141416')};color:${hitlyToken('--foreground', '#e9e9ec')};border-left:1px solid ${hitlyToken('--border', 'rgba(255,255,255,0.09)')};font-family:${hitlyToken('--font-body', 'var(--font-sans)')};box-shadow:0 0 40px ${hitlyToken('--scrim', 'rgba(0,0,0,0.55)')}',
    // Phones get the whole screen: a 38rem drawer is the screen there anyway.
    '@media (max-width:40rem){.hitly-sheet{max-width:none;border-left:0;border-radius:0;box-shadow:none}}',
    '.hitly-sheet-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid ${hitlyToken('--border', 'rgba(255,255,255,0.09)')};flex:none}',
    '.hitly-sheet-title{font-family:${hitlyToken('--font-display', 'var(--font-sans)')};font-size:${hitlyToken('--text-subheading', '.875rem')};font-weight:600}',
    '.hitly-sheet-title .hitly-brand{font-family:inherit}',
    '.hitly-sheet-close{appearance:none;border:0;background:transparent;color:${hitlyToken('--muted-foreground', '#a1a1aa')};font-size:22px;line-height:1;padding:4px 8px;cursor:pointer;border-radius:${hitlyToken('--radius-md', '8px')}}',
    '.hitly-sheet-close:hover{background:${hitlyToken('--fill-subtle', 'rgba(255,255,255,0.05)')};color:${hitlyToken('--foreground', '#e9e9ec')}}',
    '.hitly-sheet-body{flex:1;min-height:0;overflow:auto}',
  ].join('\\n');
  function injectStyle(id, cssText) {
    try {
      if (document.getElementById(id)) return;
      var style = el('style');
      style.id = id;
      text(style, cssText);
      (document.head || document.documentElement).appendChild(style);
    } catch (e) { warn('hitly connections: style injection failed', e); }
  }
  var lastCards = null;
  var pending = false;
  function fetchCards() {
    if (pending) return Promise.resolve(false);
    pending = true;
    var url = OPT.basePath + '/cards/api';
    var projectId = factoryProjectId();
    if (projectId) url += '?factoryProjectId=' + encodeURIComponent(projectId);
    return fetch(url, { credentials: 'include', headers: { accept: 'application/json' } })
      .then(function (response) {
        if (!response || !response.ok) throw new Error('cards ' + (response ? response.status : 'failed'));
        return response.json();
      })
      .then(function (payload) {
        var cards = payload && Array.isArray(payload.cards) ? payload.cards : [];
        pending = false;
        // No cards is still the truth about this screen: render the section with
        // no rows rather than keep watching for an anchor that is already here.
        lastCards = cards;
        return render(cards);
      })
      .catch(function (error) {
        pending = false;
        warn('hitly connections: cards lookup failed', error);
        return false;
      });
  }
  function onSettingsChanged() {
    lastCards = null;
    tick();
  }
  var started = Date.now();
  var hasObserver = false;
  function tick() {
    try {
      if (!document.body) return;
      injectStyle('hitly-connection-card-styles', STYLE_TEXT);
      injectStyle('hitly-connection-sheet-styles', STYLE_TEXT_SHEET);
      if (!lastCards) { fetchCards(); return; }
      render(lastCards);
    } catch (e) { warn('hitly connections: render failed', e); }
  }
  document.addEventListener(CHANGED_EVENT, onSettingsChanged);
  var timer = null;
  if (typeof MutationObserver === 'function') {
    try {
      var observer = new MutationObserver(function () { tick(); });
      var watch = function () {
        if (document.body) { observer.observe(document.body, { childList: true, subtree: true }); hasObserver = true; }
        else { setTimeout(watch, OPT.pollMs); }
      };
      watch();
    } catch (e) { warn('hitly connections: observer unavailable', e); }
  }
  timer = setInterval(function () {
    if (!hasObserver) return;
    if (lastCards || Date.now() - started > OPT.maxWaitMs) clearInterval(timer);
  }, OPT.pollMs);
  tick();
})();
`
}
