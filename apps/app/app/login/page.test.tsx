/**
 * Page-level render tests for /login (hitly#367 §7): the page runs the
 * proxy-supplied ?next= through safeReturnPath, so deleting that call fails
 * HERE — every redirect control (social buttons, passkey sign-in, the email
 * form, the sign-up link) must receive the validated value or nothing at all.
 *
 * Requires --experimental-test-module-mocks (enabled in the package test
 * script), following the signup page-test pattern.
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, describe, it, mock } from 'node:test'
import type { ReactNode } from 'react'
import { cleanup, render, screen } from '@testing-library/react'

type RedirectProps = { redirectTo?: string }
const captured: { social: RedirectProps[]; passkey: RedirectProps[]; form: RedirectProps[] } = {
  social: [],
  passkey: [],
  form: [],
}

mock.module(new URL('../../../../packages/cloud/src/auth/buttons.tsx', import.meta.url).href, {
  namedExports: {
    SocialAuthButtons: (props: RedirectProps) => {
      captured.social.push(props)
      return <div data-testid="social-buttons" />
    },
  },
})
mock.module(new URL('../../components/auth-form.tsx', import.meta.url).href, {
  namedExports: {
    AuthForm: (props: RedirectProps) => {
      captured.form.push(props)
      return <div data-testid="auth-form" />
    },
  },
})
mock.module(new URL('../../components/auth-layout.tsx', import.meta.url).href, {
  namedExports: {
    AuthLayout: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
})
mock.module(new URL('../../components/passkey-sign-in.tsx', import.meta.url).href, {
  namedExports: {
    PasskeySignIn: (props: RedirectProps) => {
      captured.passkey.push(props)
      return <div data-testid="passkey-sign-in" />
    },
  },
})
mock.module(new URL('../../lib/signup.ts', import.meta.url).href, {
  namedExports: {
    isSignupEnabled: () => true,
    inviteAcceptPathFromSignup: () => null,
  },
})

async function LoginPage(searchParams: Record<string, string | string[]> = {}) {
  const { default: Page } = await import('./page')
  return Page({ searchParams: Promise.resolve(searchParams) })
}

afterEach(() => {
  cleanup()
  captured.social.length = 0
  captured.passkey.length = 0
  captured.form.length = 0
})

const SAFE = '/inbox?workspaceId=abc123'

// Absolute, scheme, dot-segment host-escapes and the encoded login loop.
const UNSAFE = [
  'https://evil.example/landing',
  'javascript:alert(1)',
  '/..//evil.example',
  '/%2e%2e//evil.example',
  '/./login',
]

describe('/login next validation (hitly#367 §7)', () => {
  for (const next of UNSAFE) {
    it(`drops an unsafe next (${JSON.stringify(next)}) from every control`, async () => {
      render(await LoginPage({ next }))
      assert.equal(captured.social.at(-1)?.redirectTo, undefined)
      assert.equal(captured.passkey.at(-1)?.redirectTo, undefined)
      assert.equal(captured.form.at(-1)?.redirectTo, undefined)
      assert.equal(
        screen.getByRole('link', { name: 'Create an account' }).getAttribute('href'),
        '/signup',
        'the sign-up link carries no next either',
      )
    })
  }

  it('drops an array next containing a hostile entry', async () => {
    render(await LoginPage({ next: ['/inbox', 'https://evil.example'] }))
    assert.equal(captured.social.at(-1)?.redirectTo, undefined)
    assert.equal(captured.passkey.at(-1)?.redirectTo, undefined)
    assert.equal(captured.form.at(-1)?.redirectTo, undefined)
  })

  it('carries a safe next to every control', async () => {
    render(await LoginPage({ next: SAFE }))
    assert.equal(captured.social.at(-1)?.redirectTo, SAFE)
    assert.equal(captured.passkey.at(-1)?.redirectTo, SAFE)
    assert.equal(captured.form.at(-1)?.redirectTo, SAFE)
    assert.equal(
      screen.getByRole('link', { name: 'Create an account' }).getAttribute('href'),
      `/signup?next=${encodeURIComponent(SAFE)}`,
    )
  })
})
