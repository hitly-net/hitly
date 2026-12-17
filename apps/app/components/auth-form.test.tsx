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

function mockFetchJson(status: number, json: unknown) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(json), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch
}

function submitLogin(props: Partial<Parameters<typeof AuthForm>[0]>, okJson: unknown) {
  const navigations: string[] = []
  mockFetchJson(200, okJson)
  render(
    createElement(AuthForm, {
      action: '/api/auth/sign-in/email',
      submitLabel: 'Log in',
      navigateImpl: (path: string) => navigations.push(path),
      ...props,
    }),
  )
  fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: 'ada@example.test' } })
  fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'correct-horse' } })
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }))
  return navigations
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve))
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

// --- Post-login return URL (hitly#353) -------------------------------------

test('successful sign-in honours a safe redirectTo', async () => {
  const navigations = submitLogin({ redirectTo: '/inbox?workspaceId=abc123' }, {})
  await flush()
  assert.deepEqual(navigations, ['/inbox?workspaceId=abc123'])
})

test('successful sign-in with an unsafe redirectTo falls back to the default page', async () => {
  const navigations = submitLogin({ redirectTo: 'https://evil.example/landing' }, {})
  await flush()
  assert.deepEqual(navigations, ['/'])
})

test('MFA-required sign-in continues to step 2 carrying next (#353)', async () => {
  const navigations = submitLogin({ redirectTo: '/inbox?workspaceId=abc123' }, { mfaRequired: true })
  await flush()
  assert.deepEqual(navigations, ['/login/mfa?next=%2Finbox%3FworkspaceId%3Dabc123'])
})

test('MFA-required sign-in with an unsafe redirectTo goes to plain /login/mfa', async () => {
  const navigations = submitLogin({ redirectTo: '//evil.example' }, { mfaRequired: true })
  await flush()
  assert.deepEqual(navigations, ['/login/mfa'])
})

test('successful sign-up without a safe redirectTo lands on the inbox default', async () => {
  const navigations: string[] = []
  mockFetchJson(200, {})
  render(
    createElement(AuthForm, {
      action: '/api/auth/sign-up/email',
      submitLabel: 'Sign up',
      redirectTo: '/\\evil.example',
      navigateImpl: (path: string) => navigations.push(path),
    }),
  )
  fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: 'ada@example.test' } })
  fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'correct-horse' } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign up' }))
  await flush()
  assert.deepEqual(navigations, ['/inbox'])
})
