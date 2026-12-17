/**
 * Page-level render tests for /login (hitly#367 §7): an unsafe `next` is
 * dropped before reaching the sign-in controls; a safe `next` is carried.
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import type { ReactNode } from 'react'
import { cleanup, render } from '@testing-library/react'

const authFormProps: { redirectTo?: string }[] = []
const socialProps: { redirectTo?: string }[] = []
const passkeyProps: { redirectTo?: string }[] = []

mock.module(new URL('../../lib/signup.ts', import.meta.url).href, {
  namedExports: {
    isSignupEnabled: () => true,
  },
})
mock.module('@hitly/cloud/auth/buttons', {
  namedExports: {
    SocialAuthButtons: (props: { redirectTo?: string }) => {
      socialProps.push(props)
      return <div data-testid="social-auth" />
    },
  },
})
mock.module(new URL('../../components/auth-form.tsx', import.meta.url).href, {
  namedExports: {
    AuthForm: (props: { redirectTo?: string }) => {
      authFormProps.push(props)
      return <div data-testid="auth-form" />
    },
  },
})
mock.module(new URL('../../components/passkey-sign-in.tsx', import.meta.url).href, {
  namedExports: {
    PasskeySignIn: (props: { redirectTo?: string }) => {
      passkeyProps.push(props)
      return <div data-testid="passkey-sign-in" />
    },
  },
})
mock.module(new URL('../../components/auth-layout.tsx', import.meta.url).href, {
  namedExports: {
    AuthLayout: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
})

async function LoginPage(searchParams: Record<string, string | string[]> = {}) {
  const { default: Page } = await import('./page')
  return Page({ searchParams: Promise.resolve(searchParams) })
}

afterEach(() => {
  cleanup()
  authFormProps.length = 0
  socialProps.length = 0
  passkeyProps.length = 0
})

test('a safe next is passed to login controls as redirectTo (#367)', async () => {
  render(await LoginPage({ next: '/inbox?workspaceId=abc123' }))
  assert.equal(authFormProps.at(-1)?.redirectTo, '/inbox?workspaceId=abc123')
  assert.equal(socialProps.at(-1)?.redirectTo, '/inbox?workspaceId=abc123')
  assert.equal(passkeyProps.at(-1)?.redirectTo, '/inbox?workspaceId=abc123')
})

for (const [name, next] of [
  ['absolute URL', 'https://evil.example/landing'],
  ['javascript scheme', 'javascript:alert(1)'],
  ['array with a hostile entry', ['/inbox', '//evil.example']],
  ['dot-segment form', '/..//evil.example'],
] as const) {
  test(`an unsafe next (${name}) is dropped before reaching login controls (#367)`, async () => {
    render(await LoginPage({ next: next as string | string[] }))
    assert.equal(authFormProps.at(-1)?.redirectTo, undefined)
    assert.equal(socialProps.at(-1)?.redirectTo, undefined)
    assert.equal(passkeyProps.at(-1)?.redirectTo, undefined)
  })
}
