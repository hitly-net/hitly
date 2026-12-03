import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

// The screen that opens every sign-in — first sign-in, and "Add account" from
// the drawer — must show the current H-and-check brand tile, not the old
// "HUMAN in the LOOP" typographic lockup (hitly#276), and must always offer
// both servers so a launch is never pinned to one host. Pin the wiring at the
// source level; the pixel correctness of app-icon.png is guarded by
// app-icons.test.ts.

const here = dirname(fileURLToPath(import.meta.url))
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

const gate = strip(readFileSync(join(here, '..', 'app', '(auth)', 'index.tsx'), 'utf8'))

test('sign-in chooser shows the current brand tile', () => {
  assert.match(
    gate,
    /import \{ HitlyBrandTile, HitlyWordmark \} from '..\/..\/src\/components\/brand\/HitlyBrand'/,
    'the chooser must import the brand tile (hitly#276)',
  )
  assert.match(gate, /<HitlyBrandTile size=\{96\} \/>/, 'the chooser renders the brand tile (hitly#276)')
  assert.doesNotMatch(gate, /HitlyMark/, 'the retired typographic lockup must not return (hitly#276)')
  assert.doesNotMatch(gate, /HUMAN|LOOP/, 'the retired lockup text must not return (hitly#276)')
})

test('sign-in chooser offers Cloud and a hosted instance on every launch', () => {
  assert.match(gate, /<HitlyWordmark size=\{16\} color=\{colors\.accentFg\} \/>/, 'Cloud button carries the HITLy wordmark')
  assert.match(gate, /Cloud/, 'Cloud choice is offered')
  assert.match(gate, /Hosted instance/, 'hosted-instance choice is offered')
  assert.match(gate, /chooseCloud\(\)/, 'Cloud goes through the session store, which pins the Cloud URL')
  assert.match(gate, /\(auth\)\/hosted/, 'Hosted goes through the URL prompt')
})

test('sign-in chooser keeps its add-account copy', () => {
  assert.match(gate, /Add an account on Cloud or a hosted instance\./)
  assert.match(gate, /Sign in to Cloud or a hosted instance\./)
})
