/**
 * Page-level render tests for /invite/[token] (hitly#367 §7): ?next= is a
 * proxy-supplied value and must pass through safeReturnPath before reaching
 * InviteAccept, so deleting that call fails HERE.
 *
 * Requires --experimental-test-module-mocks (enabled in the package test
 * script), following the signup page-test pattern.
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, describe, it, mock } from 'node:test'
import type { ReactNode } from 'react'
import { cleanup, render } from '@testing-library/react'

type InviteProps = { token: string; next?: string }
const captured: InviteProps[] = []

mock.module(new URL('../../../components/invite-accept.tsx', import.meta.url).href, {
  namedExports: {
    InviteAccept: (props: InviteProps) => {
      captured.push(props)
      return <div data-testid="invite-accept" />
    },
  },
})
mock.module(new URL('../../../components/auth-layout.tsx', import.meta.url).href, {
  namedExports: {
    AuthLayout: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
})

async function InvitePage(searchParams: Record<string, string | string[]> = {}) {
  const { default: Page } = await import('./page')
  return Page({
    params: Promise.resolve({ token: 'tok-1' }),
    searchParams: Promise.resolve(searchParams),
  })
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

describe('/invite/[token] next validation (hitly#367 §7)', () => {
  for (const next of UNSAFE) {
    it(`drops an unsafe next (${JSON.stringify(next)}) before the accept control`, async () => {
      render(await InvitePage({ next }))
      assert.equal(captured.at(-1)?.token, 'tok-1', 'the token still reaches the control')
      assert.equal(captured.at(-1)?.next, undefined)
    })
  }

  it('drops an array next containing a hostile entry', async () => {
    render(await InvitePage({ next: ['/inbox', 'https://evil.example'] }))
    assert.equal(captured.at(-1)?.next, undefined)
  })

  it('carries a safe next through to the accept control', async () => {
    render(await InvitePage({ next: SAFE }))
    assert.equal(captured.at(-1)?.next, SAFE)
  })
})
