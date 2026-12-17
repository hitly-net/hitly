import 'global-jsdom/register'
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MfaVerifyForm } from './mfa-verify-form'
import { MFA_INVALID_CODE_MESSAGE } from '@/lib/mfa'

const realFetch = globalThis.fetch
globalThis.FormData = window.FormData

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

describe('MfaVerifyForm', () => {
  it('posts the authenticator or recovery code', async () => {
    let posted: unknown
    globalThis.fetch = (async (_input, init) => {
      posted = JSON.parse(String(init?.body ?? '{}'))
      return new Response(JSON.stringify({ error: 'invalid_code' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    render(<MfaVerifyForm />)
    fireEvent.change(document.querySelector('input[name="code"]') as HTMLInputElement, { target: { value: '123456' } })
    fireEvent.submit(document.querySelector('form')!)
    await waitFor(() => assert.equal(screen.getByRole('alert').textContent, MFA_INVALID_CODE_MESSAGE))
    assert.deepEqual(posted, { code: '123456' })
  })
})

  // --- Post-login return URL survives the MFA step (hitly#353) --------------

  function submitCode(props: { redirectTo?: string }): string[] {
    const navigations: string[] = []
    globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch
    render(
      <MfaVerifyForm
        {...props}
        navigateImpl={(path: string) => navigations.push(path)}
      />,
    )
    fireEvent.change(document.querySelector('input[name="code"]') as HTMLInputElement, {
      target: { value: '123456' },
    })
    fireEvent.submit(document.querySelector('form')!)
    return navigations
  }

  it('navigates to the validated return URL after the second factor', async () => {
    const navigations = submitCode({ redirectTo: '/inbox?workspaceId=abc123' })
    await waitFor(() => assert.deepEqual(navigations, ['/inbox?workspaceId=abc123']))
  })

  it('falls back to the default page when the return URL is unsafe', async () => {
    const navigations = submitCode({ redirectTo: 'javascript:alert(1)' })
    await waitFor(() => assert.deepEqual(navigations, ['/']))
  })

  it('falls back to the default page when there is no return URL', async () => {
    const navigations = submitCode({})
    await waitFor(() => assert.deepEqual(navigations, ['/']))
  })
