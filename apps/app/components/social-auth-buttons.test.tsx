/**
 * SocialAuthButtons gate tests (Test MUST-5).
 *
 * The sign-up / login pages render social sign-in buttons ONLY for
 * providers actually configured server-side in Better Auth's
 * `socialProviders` (the shared source in @hitly/cloud/auth/providers).
 * With none configured (the OSS default) zero buttons render; with one
 * configured, exactly that one renders.
 *
 * Requires --experimental-test-module-mocks (enabled in the package test
 * script). The providers module is mocked ONCE with a mutable config; the
 * button filter logic stays the REAL `selectEnabledSocialProviders`, only
 * the `socialProviders` config is substituted.
 *
 * Clicking a button starts Better Auth social sign-in (hitly#353): the
 * server-validated `redirectTo` is forwarded as `callbackURL`, and omitted
 * when absent so Better Auth's default applies. `better-auth/react` is
 * mocked so the test pins the call, not the OAuth round trip.
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import * as realProviders from '../../../packages/cloud/src/auth/providers'

const socialCalls: Array<{ provider: string; callbackURL?: string }> = []
mock.module('better-auth/react', {
  namedExports: {
    createAuthClient: () => ({
      signIn: {
        social: async (opts: { provider: string; callbackURL?: string }) => {
          socialCalls.push(opts)
          return { data: null, error: null }
        },
      },
    }),
  },
})

const providersUrl = new URL(
  '../../../packages/cloud/src/auth/providers.ts',
  import.meta.url,
).href
const buttonsUrl = new URL(
  '../../../packages/cloud/src/auth/buttons.tsx',
  import.meta.url,
).href

const state = { configured: {} as Record<string, unknown> }

mock.module(providersUrl, {
  namedExports: {
    ...realProviders,
    // The component asks the module which providers are configured; this
    // closure feeds the scenario config through the REAL filter.
    enabledSocialProviders: () =>
      realProviders.selectEnabledSocialProviders(state.configured),
  },
})

let buttonsModule: {
  SocialAuthButtons: (props: { redirectTo?: string }) => ReturnType<typeof createElement>
} | null = null
async function loadButtons(): Promise<(props: { redirectTo?: string }) => ReturnType<typeof createElement>> {
  if (!buttonsModule) buttonsModule = (await import(buttonsUrl)) as never
  return buttonsModule.SocialAuthButtons
}
async function renderButtons(
  configured: Record<string, unknown>,
  props: { redirectTo?: string } = {},
): Promise<string> {
  state.configured = configured
  const SocialAuthButtons = await loadButtons()
  return renderToStaticMarkup(createElement(SocialAuthButtons, props))
}

test('no providers configured -> no social buttons render', async () => {
  // The real OSS module ships an empty config: that is the prod default.
  assert.deepEqual(realProviders.socialProviders, {})
  assert.deepEqual(realProviders.enabledSocialProviders(), [])
  const html = await renderButtons({})
  assert.equal(html, '')
  assert.ok(!html.includes('Continue with'))
})

test('only Google configured -> only the Google button renders', async () => {
  const html = await renderButtons({ google: { clientId: 'x', clientSecret: '***' } })
  assert.ok(html.includes('data-social-provider="google"'), 'google button renders')
  assert.ok(html.includes('Continue with Google'))
  assert.ok(!html.includes('data-social-provider="microsoft"'), 'no microsoft button')
  assert.ok(!html.includes('Continue with Microsoft'))
})

test('only Microsoft configured -> only the Microsoft button renders', async () => {
  const html = await renderButtons({ microsoft: { clientId: 'x', clientSecret: '***' } })
  assert.ok(html.includes('data-social-provider="microsoft"'), 'microsoft button renders')
  assert.ok(html.includes('Continue with Microsoft'))
  assert.ok(!html.includes('data-social-provider="google"'), 'no google button')
  assert.ok(!html.includes('Continue with Google'))
})

test('unknown providers render no UI; both configured render both buttons', async () => {
  const unknown = await renderButtons({ someOtherOidc: {} })
  assert.equal(unknown, '', 'providers the UI does not know render nothing')
  const both = await renderButtons({ google: {}, microsoft: {} })
  assert.ok(both.includes('Continue with Google'))
  assert.ok(both.includes('Continue with Microsoft'))
  assert.equal((both.match(/<button/g) ?? []).length, 2)
})

test('clicking a provider button starts social sign-in with the return URL', async () => {
  state.configured = { google: {}, microsoft: {} }
  const SocialAuthButtons = await loadButtons()
  const view = render(
    createElement(SocialAuthButtons, { redirectTo: '/inbox?workspaceId=abc123' }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(socialCalls, [
    { provider: 'google', callbackURL: '/inbox?workspaceId=abc123' },
  ])
  view.unmount()
  cleanup()
})

test('without a return URL the social sign-in omits callbackURL', async () => {
  socialCalls.length = 0
  state.configured = { google: {}, microsoft: {} }
  const SocialAuthButtons = await loadButtons()
  const view = render(createElement(SocialAuthButtons, {}))
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Microsoft' }))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(socialCalls.length, 1)
  assert.equal(socialCalls[0].provider, 'microsoft')
  assert.ok(!('callbackURL' in socialCalls[0]), 'callbackURL omitted, Better Auth default applies')
  view.unmount()
  cleanup()
})
