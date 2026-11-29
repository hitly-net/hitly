import 'global-jsdom/register'
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ProjectWebhookSecret } from './project-webhook-secret'
import type { WebhookSecretRevealResult, WebhookSecretRotateResult } from '@/actions/projects'
import type { GateBlockedResult } from '@/lib/verified-gate'
import { gateBlockedResult } from '@/lib/verified-gate'

/**
 * Render test (S12/S13 pattern, issue #226): gate-blocked reveal and rotate
 * render the shared "Verify your email to continue" state — never a raw
 * object, 500 or error id; the secret never appears before an authorized
 * reveal; a rotate shows the copy-now overlap notice with the new secret.
 */

afterEach(() => cleanup())

const ROTATED = 'whsec_rotated_new_value_0123456789'

function autoConfirm() {
  const confirm = () => true
  window.confirm = confirm
  ;(globalThis as unknown as { confirm?: unknown }).confirm = confirm
}

function click(name: RegExp) {
  fireEvent.click(screen.getByRole('button', { name }))
}

function blocked(): GateBlockedResult {
  return gateBlockedResult()
}

describe('ProjectWebhookSecret gate-blocked reveal/rotate', () => {
  it('renders the verify state (not a raw result / throw) when reveal is gate-blocked', async () => {
    let calls = 0
    const reveal = async (): Promise<GateBlockedResult> => {
      calls += 1
      return blocked()
    }
    const { container } = render(
      <ProjectWebhookSecret projectId="prj_x" keyId="whk_deadbeef" reveal={reveal} regenerate={async () => blocked()} />,
    )
    // Masked before any reveal: only the stable key id shows, never a secret.
    assert.match(container.textContent ?? '', /whk_deadbeef/)
    assert.ok(!container.textContent?.includes('whsec_rotated'), 'no secret in the DOM before reveal')
    click(/Reveal/i)
    await waitFor(() => assert.ok(screen.queryByTestId('verify-email-required'), 'blocked state renders'))
    const box = screen.getByTestId('verify-email-required')
    assert.match(box.textContent ?? '', /Verify your email to continue/)
    assert.match(box.textContent ?? '', /Resend verification email/, 'resend link is offered')
    assert.equal(box.getAttribute('role'), 'status')
    assert.equal(calls, 1, 'the action completed normally (returned, did not throw)')
    assert.ok(!container.textContent?.includes('email_not_verified'), 'no raw error id rendered')
  })

  it('renders the verify state when rotate is gate-blocked and keeps the masked display', async () => {
    const regenerate = async (): Promise<GateBlockedResult> => blocked()
    autoConfirm()
    const { container } = render(
      <ProjectWebhookSecret
        projectId="prj_x"
        keyId="whk_deadbeef"
        reveal={async (): Promise<WebhookSecretRevealResult> => ({ keyId: 'whk_deadbeef', webhookSecret: ROTATED })}
        regenerate={regenerate}
      />,
    )
    click(/Rotate/i)
    await waitFor(() => assert.ok(screen.queryByTestId('verify-email-required'), 'blocked state renders'))
    assert.ok(!container.textContent?.includes(ROTATED), 'a refused rotate exposes no secret')
    assert.ok(!container.textContent?.includes('email_not_verified'), 'no raw error id rendered')
  })

  it('a successful rotate shows the copy-now overlap notice with the new secret', async () => {
    const regenerate = async (): Promise<WebhookSecretRotateResult> => ({
      keyId: 'whk_newkey',
      webhookSecret: ROTATED,
      overlapUntil: Math.floor(Date.now() / 1000) + 3600,
      retainedKeys: 1,
    })
    autoConfirm()
    render(
      <ProjectWebhookSecret
        projectId="prj_x"
        keyId="whk_old"
        reveal={async (): Promise<WebhookSecretRevealResult> => ({ keyId: 'whk_old', webhookSecret: ROTATED })}
        regenerate={regenerate}
      />,
    )
    click(/Rotate/i)
    await waitFor(() => assert.ok(screen.queryByText(/copy now/i), 'copy-now notice renders'))
    assert.ok(screen.getByText(/copy now/i).textContent?.includes(ROTATED), 'new secret shown once')
    assert.ok(screen.queryByText(/stops verifying/i), 'overlap window is named')
    assert.equal(screen.queryByTestId('verify-email-required'), null)
  })

  it('a successful reveal discloses the secret; Hide masks it again', async () => {
    const reveal = async (): Promise<WebhookSecretRevealResult> => ({ keyId: 'whk_deadbeef', webhookSecret: ROTATED })
    const { container } = render(
      <ProjectWebhookSecret projectId="prj_x" keyId="whk_deadbeef" reveal={reveal} regenerate={async () => blocked()} />,
    )
    click(/Reveal/i)
    await waitFor(() => assert.ok(container.textContent?.includes(ROTATED), 'revealed secret visible'))
    click(/Hide/i)
    assert.ok(!container.textContent?.includes(ROTATED), 'hidden again without a second action call')
  })

  it('window.confirm cancel does not call the rotate action at all', async () => {
    let calls = 0
    const regenerate = async (): Promise<WebhookSecretRotateResult> => {
      calls += 1
      return { keyId: 'whk_newkey', webhookSecret: ROTATED, overlapUntil: 0, retainedKeys: 0 }
    }
    const originalConfirm = window.confirm
    window.confirm = () => false
    ;(globalThis as unknown as { confirm?: unknown }).confirm = () => false
    try {
      render(
        <ProjectWebhookSecret
          projectId="prj_x"
          keyId="whk_old"
          reveal={async (): Promise<WebhookSecretRevealResult> => ({ keyId: 'whk_old', webhookSecret: ROTATED })}
          regenerate={regenerate}
        />,
      )
      click(/Rotate/i)
      await new Promise((resolve) => setTimeout(resolve, 0))
      assert.equal(calls, 0)
    } finally {
      window.confirm = originalConfirm
      delete (globalThis as unknown as { confirm?: unknown }).confirm
    }
  })

  it('readOnly hides the Rotate control', () => {
    render(
      <ProjectWebhookSecret
        projectId="prj_x"
        keyId="whk_old"
        readOnly
        reveal={async (): Promise<WebhookSecretRevealResult> => ({ keyId: 'whk_old', webhookSecret: ROTATED })}
        regenerate={async () => blocked()}
      />,
    )
    assert.equal(screen.queryByRole('button', { name: /Rotate/i }), null)
  })
})
