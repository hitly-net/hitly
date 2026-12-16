/**
 * Page-level render tests for /login/mfa (hitly#367 §7): the return URL
 * rides through the MFA step in ?next= and must be re-validated with
 * safeReturnPath before reaching MfaVerifyForm, so deleting that call fails
 * HERE.
 *
 * Requires --experimental-test-module-mocks (enabled in the package test
 * script), following the signup page-test pattern.
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, describe, it, mock } from 'node:test'
import type { ReactNode } from 'react'
import { cleanup, render } from '@testing-library/react'

type RedirectProps = { redirectTo?: string }
const captured: RedirectProps[] = []

mock.module(new URL('../../../components/mfa-verify-form.tsx', import.meta.url).href, {
  namedExports: {
    MfaVerifyForm: (props: RedirectProps) => {
      captured.push(props)
      return <div data-testid="mfa-verify-form" />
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
  captured.length = 0
})

const SAFE = '/inbox?workspaceId=abc123'

const UNSAFE = [
  'https://evil.example/landing',
  'javascript:alert(1)',
  '/..//evil.example',
  '/%2e%2e//evil.example',
  '/./login',
]

describe('/login/mfa next validation (hitly#367 §7)', () => {
  for (const next of UNSAFE) {
    it(`drops an unsafe next (${JSON.stringify(next)}) before the form`, async () => {
      render(await MfaPage({ next }))
      assert.equal(captured.at(-1)?.redirectTo, undefined)
    })
  }

  it('drops an array next containing a hostile entry', async () => {
    render(await MfaPage({ next: ['/inbox', 'https://evil.example'] }))
    assert.equal(captured.at(-1)?.redirectTo, undefined)
  })

  it('carries a safe next through to the form', async () => {
    render(await MfaPage({ next: SAFE }))
    assert.equal(captured.at(-1)?.redirectTo, SAFE)
  })
})
