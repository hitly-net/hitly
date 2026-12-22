import 'global-jsdom/register'
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ProjectCallbacks } from './project-callbacks'
import { gateBlockedResult } from '@/lib/verified-gate'
import type { RegisteredCallbackPublic } from '@/lib/registered-callbacks'

/**
 * Project settings → Callbacks (issue #222): the secret is write-only in the
 * UI as well as in storage. These render tests pin that the add form posts
 * the entered triple exactly once and then holds nothing, that a saved row
 * shows only the fingerprint, and that rotate/remove address the row by id.
 */

afterEach(() => cleanup())

const SECRET = 'sk_live_super_secret_value_never_echoed'
const URL_OK = 'https://hooks.example.com/hitly'

function row(overrides: Partial<RegisteredCallbackPublic> = {}): RegisteredCallbackPublic {
  return {
    id: 'cb_0123456789ab',
    url: URL_OK,
    authMode: 'bearer',
    fingerprint: 'deadbeef',
    createdAt: 1_735_000_000,
    updatedAt: 1_735_000_000,
    receiveDecisionsWithoutCallbackUrl: false,
    ...overrides,
  }
}

function filledForm(secret = SECRET) {
  fireEvent.change(screen.getByLabelText(/Callback URL/i), { target: { value: URL_OK } })
  fireEvent.change(screen.getByLabelText(/Auth mode/i), { target: { value: 'standard-webhooks' } })
  fireEvent.change(screen.getByLabelText(/Shared secret/i), { target: { value: secret } })
}

describe('ProjectCallbacks (issue #222)', () => {
  it('submits the entered url, mode and secret exactly once, then holds nothing', async () => {
    const calls: Array<{
      url: string
      authMode: string
      secret: string
      receiveDecisionsWithoutCallbackUrl?: boolean
    }> = []
    render(
      <ProjectCallbacks
        projectId="prj_1"
        callbacks={[]}
        add={async (_projectId, input) => {
          calls.push(input)
          return { ok: true, callback: row() }
        }}
      />,
    )
    filledForm()
    fireEvent.click(screen.getByRole('button', { name: /Add callback/i }))

    await waitFor(() => assert.equal(calls.length, 1, 'posted once'))
    assert.deepEqual(calls[0], {
      url: URL_OK,
      authMode: 'standard-webhooks',
      secret: SECRET,
      // Issue #158: the add-form default is OFF.
      receiveDecisionsWithoutCallbackUrl: false,
    })
    const secretInput = screen.getByLabelText(/Shared secret/i) as HTMLInputElement
    const urlInput = screen.getByLabelText(/Callback URL/i) as HTMLInputElement
    await waitFor(() => assert.equal(secretInput.value, '', 'the secret field is wiped after saving'))
    assert.equal(urlInput.value, '', 'the url field is wiped after saving')
    assert.equal(secretInput.type, 'password', 'the secret field is a password field')
    assert.equal(secretInput.getAttribute('autocomplete'), 'off')
  })

  it('renders a saved row as fingerprint only — the secret never appears', () => {
    const { container } = render(
      <ProjectCallbacks projectId="prj_1" callbacks={[row({ authMode: 'standard-webhooks' })]} />,
    )
    assert.ok(container.textContent?.includes(URL_OK), 'the url is shown')
    assert.ok(container.textContent?.includes('deadbeef'), 'the fingerprint is shown')
    assert.ok(!container.textContent?.includes(SECRET), 'the secret is never rendered')
    // Only the table is in scope here: the add form's helper copy mentions the
    // whsec_ prefix on purpose. Nothing that came from the stored row may.
    const table = container.querySelector('table')?.textContent ?? ''
    assert.ok(!table.includes('whsec_'), 'no secret-shaped text in the list')
    assert.ok(!table.includes(SECRET), 'no secret in the list')
    assert.ok(!screen.queryByRole('button', { name: /reveal/i }), 'there is no reveal control')
    assert.ok(!screen.queryByRole('button', { name: /^copy/i }), 'there is no copy control')
    assert.match(container.textContent ?? '', /Secret saved/)
    assert.match(container.textContent ?? '', /Standard Webhooks/)
  })

  it('rotates and removes by row id', async () => {
    const rotated: Array<{ id: string; secret: string }> = []
    const removed: string[] = []
    window.confirm = () => true
    render(
      <ProjectCallbacks
        projectId="prj_1"
        callbacks={[row({ id: 'cb_first' }), row({ id: 'cb_second', url: 'https://other.example.com/hook' })]}
        rotate={async (_projectId, id, secret) => {
          rotated.push({ id, secret })
          return { ok: true, callback: row({ id, fingerprint: 'f00dbeef' }) }
        }}
        remove={async (_projectId, id) => {
          removed.push(id)
          return { ok: true }
        }}
      />,
    )
    fireEvent.click(screen.getAllByRole('button', { name: /Rotate secret/i })[1])
    fireEvent.change(screen.getByLabelText(/New secret/i), { target: { value: 'a-fresh-rotated-secret' } })
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }))
    await waitFor(() => assert.equal(rotated.length, 1))
    assert.deepEqual(rotated[0], { id: 'cb_second', secret: 'a-fresh-rotated-secret' })

    fireEvent.click(screen.getAllByRole('button', { name: /Remove/i })[0])
    await waitFor(() => assert.deepEqual(removed, ['cb_first']))
  })

  it('shows a validation refusal inline instead of losing it', async () => {
    render(
      <ProjectCallbacks
        projectId="prj_1"
        callbacks={[]}
        add={async () => ({ error: 'Callback URL must use https' })}
      />,
    )
    filledForm()
    fireEvent.click(screen.getByRole('button', { name: /Add callback/i }))
    await waitFor(() => assert.ok(screen.queryByText(/must use https/i), 'the refusal is shown'))
    // The entered values stay put so the operator can fix the URL in place.
    assert.equal((screen.getByLabelText(/Shared secret/i) as HTMLInputElement).value, SECRET)
  })

  it('renders the verify state when the save is gate-blocked', async () => {
    render(
      <ProjectCallbacks
        projectId="prj_1"
        callbacks={[]}
        add={async () => gateBlockedResult()}
      />,
    )
    filledForm()
    fireEvent.click(screen.getByRole('button', { name: /Add callback/i }))
    await waitFor(() => assert.ok(screen.queryByTestId('verify-email-required'), 'blocked state renders'))
  })

  it('is read-only for callers without admin (no add form, no row actions)', () => {
    render(<ProjectCallbacks projectId="prj_1" callbacks={[row()]} readOnly />)
    assert.equal(screen.queryByRole('button', { name: /Add callback/i }), null)
    assert.equal(screen.queryByRole('button', { name: /Rotate secret/i }), null)
    assert.equal(screen.queryByRole('button', { name: /Remove/i }), null)
    assert.ok(screen.getByText(/Project admins manage callbacks/i))
  })

  // Issue #158: per-callback opt-in for decisions with no callback_url.
  it('add form: opt-in off by default, true when ticked', async () => {
    const calls: Array<{ receiveDecisionsWithoutCallbackUrl?: boolean }> = []
    render(
      <ProjectCallbacks
        projectId="prj_1"
        callbacks={[]}
        add={async (_projectId, input) => {
          calls.push(input)
          return { ok: true, callback: row() }
        }}
      />,
    )
    filledForm()
    assert.equal(
      (screen.getByLabelText(/Receive decisions with no callback_url/i) as HTMLInputElement).checked,
      false,
      'the add-form opt-in is off by default',
    )
    fireEvent.click(screen.getByLabelText(/Receive decisions with no callback_url/i))
    fireEvent.click(screen.getByRole('button', { name: /Add callback/i }))
    await waitFor(() => assert.equal(calls.length, 1))
    assert.equal(calls[0].receiveDecisionsWithoutCallbackUrl, true)
    // The form resets for the next entry.
    await waitFor(() =>
      assert.equal(
        (screen.getByLabelText(/Receive decisions with no callback_url/i) as HTMLInputElement).checked,
        false,
      ),
    )
  })

  it('row toggle: flips the opt-in for exactly that row id', async () => {
    const toggled: Array<{ id: string; next: boolean }> = []
    render(
      <ProjectCallbacks
        projectId="prj_1"
        callbacks={[row({ id: 'cb_first' }), row({ id: 'cb_second', url: 'https://other.example.com/hook' })]}
        setReceive={async (_projectId, id, receiveDecisionsWithoutCallbackUrl) => {
          toggled.push({ id, next: receiveDecisionsWithoutCallbackUrl })
          return { ok: true, callback: row({ id, receiveDecisionsWithoutCallbackUrl }) }
        }}
      />,
    )
    // Row checkboxes are named `… for <url>`; the add-form opt-in has no url in
    // its accessible name, so `/ for /i` scopes these queries to the registry.
    const boxes = screen.getAllByRole('checkbox', { name: /Receive decisions with no callback_url for/i })
    assert.equal(boxes.length, 2)
    assert.equal((boxes[1] as HTMLInputElement).checked, false, 'renders the stored off state')
    fireEvent.click(boxes[1])
    await waitFor(() => assert.deepEqual(toggled, [{ id: 'cb_second', next: true }]))
  })

  it('row toggle: renders the stored on state and can switch it back off', async () => {
    const toggled: Array<{ id: string; next: boolean }> = []
    render(
      <ProjectCallbacks
        projectId="prj_1"
        callbacks={[row({ id: 'cb_on', receiveDecisionsWithoutCallbackUrl: true })]}
        setReceive={async (_projectId, id, receiveDecisionsWithoutCallbackUrl) => {
          toggled.push({ id, next: receiveDecisionsWithoutCallbackUrl })
          return { ok: true, callback: row({ id, receiveDecisionsWithoutCallbackUrl }) }
        }}
      />,
    )
    const box = screen.getByRole('checkbox', {
      name: new RegExp(`Receive decisions with no callback_url for ${URL_OK}`, 'i'),
    }) as HTMLInputElement
    assert.equal(box.checked, true, 'renders the stored on state')
    fireEvent.click(box)
    await waitFor(() => assert.deepEqual(toggled, [{ id: 'cb_on', next: false }]))
  })

  it('row toggle: disabled for read-only viewers', () => {
    render(<ProjectCallbacks projectId="prj_1" callbacks={[row({ receiveDecisionsWithoutCallbackUrl: true })]} readOnly />)
    const box = screen.getByRole('checkbox', { name: /Receive decisions with no callback_url for/i }) as HTMLInputElement
    assert.equal(box.checked, true, 'the state is still visible')
    assert.equal(box.disabled, true, 'but not editable without admin')
  })
})
