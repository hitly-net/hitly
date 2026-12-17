/**
 * Page-level render tests for /invite/[token] (hitly#367 §7): an unsafe
 * `next` is dropped before reaching InviteAccept; a safe `next` is carried.
 *
 * Lives next to the route folder (not inside `[token]/`) so `node --test`
 * does not treat `[token]` as a character-class glob and silently skip the file.
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import type { ReactNode } from 'react'
import { cleanup, render } from '@testing-library/react'

const inviteProps: { token?: string; next?: string }[] = []

mock.module(new URL('../../components/invite-accept.tsx', import.meta.url).href, {
  namedExports: {
    InviteAccept: (props: { token: string; next?: string }) => {
      inviteProps.push(props)
      return <div data-testid="invite-accept" />
    },
  },
})
mock.module(new URL('../../components/auth-layout.tsx', import.meta.url).href, {
  namedExports: {
    AuthLayout: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
})

async function InvitePage(
  token: string,
  searchParams: Record<string, string | string[]> = {},
) {
  const { default: Page } = await import('./[token]/page')
  return Page({
    params: Promise.resolve({ token }),
    searchParams: Promise.resolve(searchParams),
  })
}

afterEach(() => {
  cleanup()
  inviteProps.length = 0
})

test('a safe next is passed to InviteAccept (#367)', async () => {
  render(await InvitePage('tok-abc', { next: '/inbox?workspaceId=abc123' }))
  assert.equal(inviteProps.at(-1)?.token, 'tok-abc')
  assert.equal(inviteProps.at(-1)?.next, '/inbox?workspaceId=abc123')
})

for (const [name, next] of [
  ['absolute URL', 'https://evil.example/landing'],
  ['javascript scheme', 'javascript:alert(1)'],
  ['array with a hostile entry', ['/inbox', '//evil.example']],
  ['dot-segment form', '/..//evil.example'],
] as const) {
  test(`an unsafe next (${name}) is dropped before reaching InviteAccept (#367)`, async () => {
    render(await InvitePage('tok-abc', { next: next as string | string[] }))
    assert.equal(inviteProps.at(-1)?.next, undefined)
  })
}
