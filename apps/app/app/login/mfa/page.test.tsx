/**
 * Page-level render tests for /login/mfa (hitly#367 §7): an unsafe `next` is
 * dropped before reaching the MFA form; a safe `next` is carried.
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import type { ReactNode } from 'react'
import { cleanup, render } from '@testing-library/react'

const formProps: { redirectTo?: string }[] = []

mock.module(new URL('../../../components/mfa-verify-form.tsx', import.meta.url).href, {
  namedExports: {
    MfaVerifyForm: (props: { redirectTo?: string }) => {
      formProps.push(props)
      return <div data-testid="mfa-form" />
    },
  },
})
mock.module(new URL('../../../components/auth-layout.tsx', import.meta.url).href, {
  namedExports: {
    AuthLayout: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
})

async function MfaPage(searchParams: Record<string, string | string[]> = {}) {
  const { default: Page } = await import('./page')
  return Page({ searchParams: Promise.resolve(searchParams) })
}

afterEach(() => {
  cleanup()
  formProps.length = 0
})

test('a safe next is passed to the MFA form as redirectTo (#367)', async () => {
  render(await MfaPage({ next: '/inbox?workspaceId=abc123' }))
  assert.equal(formProps.at(-1)?.redirectTo, '/inbox?workspaceId=abc123')
})

for (const [name, next] of [
  ['absolute URL', 'https://evil.example/landing'],
  ['javascript scheme', 'javascript:alert(1)'],
  ['array with a hostile entry', ['/inbox', '//evil.example']],
  ['dot-segment form', '/..//evil.example'],
] as const) {
  test(`an unsafe next (${name}) is dropped before reaching the MFA form (#367)`, async () => {
    render(await MfaPage({ next: next as string | string[] }))
    assert.equal(formProps.at(-1)?.redirectTo, undefined)
  })
}
