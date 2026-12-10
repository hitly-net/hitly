/**
 * AuthForm body tests.
 *
 * Pins that extraBody (the #335 age-confirmation flag from SignupAgeGate)
 * is merged into the JSON sent to the better-auth endpoint, and that form
 * fields still flow through.
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AuthForm } from './auth-form'

// global-jsdom gives us window/document, but the global FormData stays
// Node's undici one, which rejects jsdom HTMLFormElement. Use jsdom's.
globalThis.FormData = (globalThis as unknown as { window: { FormData: typeof FormData } })
  .window.FormData

const realFetch = globalThis.fetch
const calls: { url: string; body: Record<string, unknown> }[] = []

function mockFetch() {
  calls.length = 0
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    // Non-ok on purpose: keeps the test off window.location navigation.
    return new Response(JSON.stringify({ message: 'stopped after capture' }), { status: 400 })
  }) as typeof fetch
}

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

test('sign-up submit merges extraBody into the JSON body (#335)', async () => {
  mockFetch()
  render(
    createElement(AuthForm, {
      action: '/api/auth/sign-up/email',
      submitLabel: 'Sign up',
      extraFields: 'name',
      extraBody: { ageConfirmed: true },
    }),
  )
  fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Ada' } })
  fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: 'ada@example.test' } })
  fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'correct-horse' } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign up' }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/auth/sign-up/email')
  assert.deepEqual(calls[0].body, {
    name: 'Ada',
    email: 'ada@example.test',
    password: 'correct-horse',
    ageConfirmed: true,
  })
})

test('login submit without extraBody sends only form fields', async () => {
  mockFetch()
  render(
    createElement(AuthForm, {
      action: '/api/auth/sign-in/email',
      submitLabel: 'Log in',
    }),
  )
  fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: 'ada@example.test' } })
  fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'correct-horse' } })
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, { email: 'ada@example.test', password: 'correct-horse' })
})
