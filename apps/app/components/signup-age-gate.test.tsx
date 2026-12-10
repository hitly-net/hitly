/**
 * SignupAgeGate tests (hitly-net/hitly#335).
 *
 * The "I confirm I am 13 or over." checkbox is required and unticked by
 * default; until it is ticked, the sign-up controls are inside a disabled
 * fieldset. Ticking (and unticking) mirrors the affirmation to
 * POST /api/v1/age-confirmation so it can survive the social OAuth redirect;
 * a failed sync must not throw into the UI (the server is the real gate).
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SignupAgeGate } from './signup-age-gate'

const fetchCalls: { url: string; body: unknown }[] = []
const realFetch = globalThis.fetch

function mockFetch(behavior: 'ok' | 'fail') {
  fetchCalls.length = 0
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), body: init?.body })
    if (behavior === 'fail') throw new TypeError('fetch failed')
    return new Response('{"ok":true}', { status: 200 })
  }) as typeof fetch
}

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

function renderGate() {
  return render(
    createElement(SignupAgeGate, undefined, createElement('button', null, 'Sign up')),
  )
}

test('checkbox is present, unticked by default, with the exact legal copy', () => {
  renderGate()
  const checkbox = screen.getByRole('checkbox') as HTMLInputElement
  assert.equal(checkbox.checked, false, 'unticked by default')
  screen.getByText('I confirm I am 13 or over.')
})

test('sign-up controls sit in a disabled fieldset until the box is ticked', () => {
  const { container } = renderGate()
  const fieldset = container.querySelector('fieldset')
  assert.ok(fieldset, 'controls are wrapped in a fieldset')
  assert.equal((fieldset as HTMLFieldSetElement).disabled, true)
})

test('ticking enables the fieldset and syncs confirmed:true to the cookie route', async () => {
  mockFetch('ok')
  const { container } = renderGate()
  fireEvent.click(screen.getByRole('checkbox'))
  const fieldset = container.querySelector('fieldset') as HTMLFieldSetElement
  assert.equal(fieldset.disabled, false)
  assert.equal(fetchCalls.length, 1)
  assert.equal(fetchCalls[0].url, '/api/v1/age-confirmation')
  assert.deepEqual(JSON.parse(String(fetchCalls[0].body)), { confirmed: true })
})

test('unticking disables again and clears the cookie', () => {
  mockFetch('ok')
  const { container } = renderGate()
  const checkbox = screen.getByRole('checkbox')
  fireEvent.click(checkbox)
  fireEvent.click(checkbox)
  assert.equal((container.querySelector('fieldset') as HTMLFieldSetElement).disabled, true)
  assert.equal(fetchCalls.length, 2)
  assert.deepEqual(JSON.parse(String(fetchCalls[1].body)), { confirmed: false })
})

test('a failed cookie sync never throws and leaves the UX gate intact', () => {
  mockFetch('fail')
  const { container } = renderGate()
  fireEvent.click(screen.getByRole('checkbox'))
  const fieldset = container.querySelector('fieldset') as HTMLFieldSetElement
  assert.equal(fieldset.disabled, false, 'local state still gates the UX')
  assert.equal(fetchCalls.length, 1, 'the attempt was made; the server remains the real gate')
})

test('the gating notice tells the user why controls are disabled', () => {
  const { container } = renderGate()
  const notice = screen.getByText(/must be 13 or over/)
  const fieldset = container.querySelector('fieldset') as HTMLFieldSetElement
  assert.equal(fieldset.getAttribute('aria-describedby'), notice.id)
})
