/**
 * Render test for the hero chat card.
 *
 * Pins the hero card copy contract: the framework list is not a chat bubble,
 * it is a muted footer line sitting below the last bubble inside the card.
 *
 * Run with: yarn workspace @hitly/web test
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HeroChat } from './hero-chat'

// Components compiled outside the app's tsconfig under tsx use the classic
// JSX runtime (same shim as pricing.test.tsx).
Object.assign(globalThis, { React })

const FOOTER_COPY =
  'Supports any framework: Mastra, Hermes, HTTP, LangGraph, Temporal and more'

function render(): string {
  return renderToStaticMarkup(React.createElement(HeroChat))
}

test('hero card drops the framework bubble', () => {
  const markup = render()
  assert.ok(
    !markup.includes('for Mastra, Hermes, HTTP, LangGraph, and Temporal'),
    'the framework list must not appear as a chat bubble',
  )
  // The intro bubble is followed directly by the "Frameworks pause" bubble.
  const intro = markup.indexOf('HITLy is an approval inbox for agent work')
  const pause = markup.indexOf('Frameworks pause')
  assert.ok(intro >= 0 && pause > intro, 'intro bubble must precede Frameworks pause')
  assert.ok(
    !/Mastra|Hermes|LangGraph|Temporal/.test(markup.slice(intro, pause)),
    'no framework names may sit between the intro and Frameworks pause bubbles',
  )
})

test('framework list renders as a muted footer line, not a bubble', () => {
  const markup = render()
  const footer = markup
    .match(/<p[^>]*>([^<]*)<\/p>/g)
    ?.find((tag) => tag.includes(FOOTER_COPY))
  assert.ok(footer, `footer line "${FOOTER_COPY}" must render inside the card`)
  const className = footer.match(/class="([^"]*)"/)?.[1] ?? ''
  assert.match(className, /\btext-xs\b/, 'footer must be small text')
  assert.match(className, /\btext-zinc-500\b/, 'footer must be muted in light mode')
  assert.match(className, /\bdark:text-zinc-400\b/, 'footer must be muted in dark mode')
  for (const bubbleClass of ['rounded-2xl', 'bg-zinc-900', 'bg-white', 'px-4']) {
    assert.ok(
      !className.includes(bubbleClass),
      `footer must not carry bubble styling (${bubbleClass})`,
    )
  }
})

test('footer is the last line in the card and appears once', () => {
  const markup = render()
  assert.equal(
    markup.split(FOOTER_COPY).length - 1,
    1,
    'the footer line must render exactly once',
  )
  assert.ok(
    markup.indexOf(FOOTER_COPY) > markup.indexOf('HITLy resumes the original workflow.'),
    'footer must sit below the last bubble',
  )
})
