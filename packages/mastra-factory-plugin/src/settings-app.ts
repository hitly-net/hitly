/**
 * Client behavior for the HITLy settings surfaces (hitly-net/hitly#221).
 *
 * One script runs in both the standalone page and the in-app sheet. The difference
 * is what happens after a successful save/test/disconnect:
 * - page mode reloads (the server renders the whole document);
 * - sheet mode must not reload the Factory SPA, so it re-renders the fragment from
 *   the panel endpoint and dispatches `hitly-settings-changed` so the boot script can
 *   refresh the Connections card statuses in place.
 *
 * It is served as a classic script, so it stays ES5-ish, self-contained, and free of
 * any build step.
 */

export interface SettingsAppOptions {
  /** Fallback base path when the markup does not carry `data-hitly-base-path`. */
  basePath?: string
}

export function renderSettingsAppScript(options: SettingsAppOptions = {}): string {
  const fallbackBase = options.basePath ?? '/web/integrations/hitly/settings'
  return `(function () {
  'use strict';
  var FALLBACK_BASE = ${JSON.stringify(fallbackBase)};
  var CHANGED_EVENT = 'hitly-settings-changed';

  function warn(message, error) {
    if (globalThis.console && globalThis.console.warn) globalThis.console.warn('hitly settings: ' + message, error);
  }

  function textOf(element) {
    return element && element.value != null ? String(element.value).trim() : '';
  }

  function pretty(value) {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  }

  function init(root) {
    if (!root || root.__hitlySettingsBound) return;
    root.__hitlySettingsBound = true;
    var base = root.getAttribute('data-hitly-base-path') || FALLBACK_BASE;
    var embedded = root.getAttribute('data-hitly-mode') === 'panel';
    var form = root.querySelector('[data-hitly-form]');
    var result = root.querySelector('[data-hitly-result]');

    function show(prefix, payload) {
      if (!result) return;
      result.textContent = prefix + pretty(payload);
    }

    function setBusy(busy) {
      var buttons = root.querySelectorAll('button');
      for (var i = 0; i < buttons.length; i++) {
        if (busy) buttons[i].setAttribute('disabled', '');
        else buttons[i].removeAttribute('disabled');
      }
    }

    function post(path, body) {
      setBusy(true);
      show('… ', {});
      return fetch(base + path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
        .then(function (res) {
          return res.json().then(
            function (data) { return { ok: res.ok, data: data }; },
            function () { return { ok: res.ok, data: { ok: res.ok } }; },
          );
        })
        .then(function (outcome) {
          show(outcome.ok ? 'ok: ' : 'error: ', outcome.data);
          if (outcome.ok) onSaved(body && body.factoryProjectId ? String(body.factoryProjectId) : null);
          return outcome;
        })
        .catch(function (error) {
          show('error: ', { error: error instanceof Error ? error.message : String(error) });
          warn(path + ' failed', error);
        })
        .then(function () { setBusy(false); });
    }

    function onSaved(factoryProjectId) {
      if (!embedded) {
        setTimeout(function () { globalThis.location.reload(); }, 600);
        return;
      }
      // A reload would throw away the Factory screen the admin is standing on.
      // Dispatch on document, not the window: the connections bootstrap listens
      // there, and an event fired on the window never reaches a document listener.
      // Bubbling still carries it up to the window for any host-page listener.
      document.dispatchEvent(new CustomEvent(CHANGED_EVENT, { bubbles: true, detail: { factoryProjectId: factoryProjectId } }));
      refresh();
    }

    function refresh() {
      if (!embedded) return;
      var url = base + '/panel';
      var active = root.querySelector('[data-hitly-row]');
      if (active) url += '?factoryProjectId=' + encodeURIComponent(active.getAttribute('data-hitly-row'));
      var message = result ? result.textContent : '';
      fetch(url, { credentials: 'same-origin', headers: { accept: 'text/html' } })
        .then(function (res) {
          if (!res.ok) throw new Error('panel returned ' + res.status);
          return res.text();
        })
        .then(function (fragment) {
          var host = root.parentNode;
          if (!host) return;
          host.innerHTML = fragment; // same-origin, admin-gated, secret-free markup
          var next = host.querySelector('[data-hitly-settings]');
          if (!next) return;
          init(next);
          // The fresh fragment renders the updated statuses; the admin keeps the
          // confirmation they just acted on instead of watching it vanish.
          var nextResult = next.querySelector('[data-hitly-result]');
          if (nextResult && message) nextResult.textContent = message;
        })
        .catch(function (error) { warn('panel refresh failed', error); });
    }

    var buttons = root.querySelectorAll('[data-hitly-action]');
    for (var i = 0; i < buttons.length; i++) {
      (function (button) {
        button.addEventListener('click', function () {
          var factoryProjectId = button.getAttribute('data-fpid') || '';
          if (button.getAttribute('data-hitly-action') === 'test') {
            post('/test', { factoryProjectId: factoryProjectId });
            return;
          }
          // Inline two-step confirm: a native browser dialog would look — and read —
          // completely foreign inside the Factory sheet.
          if (button.getAttribute('data-hitly-confirm') === '1') {
            button.removeAttribute('data-hitly-confirm');
            post('/disconnect', { factoryProjectId: factoryProjectId });
            return;
          }
          button.setAttribute('data-hitly-confirm', '1');
          button.textContent = 'Confirm disconnect?';
          setTimeout(function () {
            if (button.getAttribute('data-hitly-confirm') !== '1') return;
            button.removeAttribute('data-hitly-confirm');
            button.textContent = 'Disconnect';
          }, 8000);
        });
      })(buttons[i]);
    }

    if (form) {
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        var elements = form.elements;
        post('/connect', {
          factoryProjectId: textOf(elements.namedItem('factoryProjectIdText')) || textOf(elements.namedItem('factoryProjectId')),
          hitlyBaseUrl: textOf(elements.namedItem('hitlyBaseUrl')),
          hitlyApiKey: textOf(elements.namedItem('hitlyApiKey')),
          projectId: textOf(elements.namedItem('projectId')),
          webhookSigningSecret: textOf(elements.namedItem('webhookSigningSecret')),
        });
      });
      if (embedded) {
        var first = form.querySelector('input,select');
        if (first && first.focus) first.focus();
      }
    }
  }

  function boot() {
    var roots = document.querySelectorAll('[data-hitly-settings]');
    for (var i = 0; i < roots.length; i++) init(roots[i]);
  }

  // The sheet injects its fragment after this script has run, so expose boot for it.
  globalThis.__hitlySettingsBoot = boot;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
`;
}
