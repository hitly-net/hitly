import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  FACTORY_THEME_BOOTSTRAP_SCRIPT,
  FACTORY_THEME_STORAGE_KEY,
  FACTORY_THEME_TOKENS,
  FACTORY_TOKEN_SOURCE_VERSION,
  hitlyToken,
  renderFactoryThemeFallbackCss,
} from './settings-theme.ts'

function block(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector}{`)
  assert.notEqual(start, -1, `fallback CSS contains a ${selector}{ block`)
  const body = css.slice(start + selector.length + 1, css.indexOf('}', start))
  const tokens: Record<string, string> = {}
  for (const declaration of body.split(';')) {
    if (!declaration.trim()) continue
    const index = declaration.indexOf(':')
    tokens[declaration.slice(0, index).trim()] = declaration.slice(index + 1).trim()
  }
  return tokens
}

test('theme bootstrap mirrors the Factory ThemeProvider contract', () => {
  assert.match(FACTORY_THEME_BOOTSTRAP_SCRIPT, new RegExp(FACTORY_THEME_STORAGE_KEY))
  assert.match(FACTORY_THEME_BOOTSTRAP_SCRIPT, /prefers-color-scheme/)
  // Factory's own default is dark, and so is ours when storage and media query say nothing.
  assert.match(FACTORY_THEME_BOOTSTRAP_SCRIPT, /var mode = 'dark'/)
  assert.match(FACTORY_THEME_BOOTSTRAP_SCRIPT, /classList\.add\(mode\)/)
  // It must be runnable as a plain script tag.
  assert.doesNotThrow(() => new Function(FACTORY_THEME_BOOTSTRAP_SCRIPT))
})

test('fallback token block is zero-specificity so Factory tokens win', () => {
  const css = renderFactoryThemeFallbackCss()
  assert.ok(css.includes(':where(:root){'), 'dark block uses :where()')
  assert.ok(css.includes(':where(html.light){'), 'light block uses :where()')
  assert.ok(!/^:root\s*\{/m.test(css), 'no plain :root block that could outrank Factory tokens')
})

test('both themes define the same tokens with values', () => {
  const css = renderFactoryThemeFallbackCss()
  const dark = block(css, ':where(:root)')
  const light = block(css, ':where(html.light)')
  assert.deepEqual(Object.keys(light), Object.keys(dark), 'light mirrors the dark token set')
  assert.deepEqual(Object.keys(dark).sort(), Object.keys(FACTORY_THEME_TOKENS.dark).sort())
  for (const [name, value] of Object.entries(dark)) assert.ok(value, `${name} has a dark value`)
  for (const [name, value] of Object.entries(light)) assert.ok(value, `${name} has a light value`)
})

test('mirrored values match the Factory 0.30.0 build they were read from', () => {
  assert.equal(FACTORY_TOKEN_SOURCE_VERSION, '0.30.0')
  // Spot-check the values that carry the most visual weight, dark vs light.
  assert.equal(FACTORY_THEME_TOKENS.dark['--background-2'], 'oklch(15.91% 0 0)')
  assert.equal(FACTORY_THEME_TOKENS.light['--background-2'], 'oklch(98.51% 0 0)')
  assert.equal(FACTORY_THEME_TOKENS.dark['--radius-card'], '1.375rem')
  assert.match(FACTORY_THEME_TOKENS.dark['--font-display'] ?? '', /Mona Sans Variable/)
})

test('hitlyToken emits a token reference with the mirrored fallback', () => {
  assert.equal(hitlyToken('--card', 'oklch(19.13% 0 0)'), 'var(--card, oklch(19.13% 0 0))')
  assert.equal(hitlyToken('card', 'red'), 'var(--card, red)')
})
