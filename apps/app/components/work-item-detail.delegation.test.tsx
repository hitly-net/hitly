/**
 * Delegation UI (issue #235): a reviewer must be able to hand an open item to
 * another project member with an optional note, and everyone who can see the
 * item must be able to see how it reached its current reviewer.
 *
 * The history list is rendered for real; the delegate form is source-pinned
 * because it is wired to a server action that cannot run outside Next.
 */
import 'global-jsdom/register'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cleanup, render } from '@testing-library/react'
import { DelegationHistory } from './delegation-history'
import type { WorkItemDelegation } from '@/lib/delegations'

const dir = path.dirname(fileURLToPath(import.meta.url))

function hop(overrides: Partial<WorkItemDelegation> = {}): WorkItemDelegation {
  return {
    at: new Date(Date.parse('2026-01-01T09:00:00.000Z')),
    byUserId: 'usr_alice',
    byName: 'Alice Reviewer',
    fromUserId: null,
    fromName: null,
    toUserId: 'usr_bob',
    toName: 'Bob Reviewer',
    ...overrides,
  }
}

afterEach(() => cleanup())

describe('DelegationHistory', () => {
  it('renders nothing when the item was never handed over', () => {
    const { container } = render(<DelegationHistory delegations={[]} />)
    assert.equal(container.innerHTML, '', 'an item nobody delegated shows no section')
  })

  it('shows who delegated to whom, and from whom', () => {
    const { getAllByRole } = render(
      <DelegationHistory
        delegations={[
          hop(),
          hop({
            at: new Date(Date.parse('2026-01-01T10:00:00.000Z')),
            byUserId: 'usr_bob',
            byName: 'Bob Reviewer',
            fromUserId: 'usr_bob',
            fromName: 'Bob Reviewer',
            toUserId: 'usr_carol',
            toName: 'Carol Reviewer',
          }),
        ]}
      />,
    )
    const hops = getAllByRole('listitem').map((li) => li.textContent ?? '')
    assert.equal(hops.length, 2, 'one row per hand-off, oldest first')
    assert.match(hops[0] ?? '', /Alice Reviewer delegated to Bob Reviewer/, 'first hop')
    assert.ok(!(hops[0] ?? '').includes('(from'), 'nothing was handed on before the first hop')
    assert.match(hops[1] ?? '', /Bob Reviewer delegated to Carol Reviewer/, 'second hop')
    assert.match(hops[1] ?? '', /\(from Bob Reviewer\)/, 'the hop that handed on says who held it before')
  })

  it('shows the note the delegator wrote, and omits it when there is none', () => {
    const withNote = render(<DelegationHistory delegations={[hop({ note: 'I am on leave this week' })]} />)
    assert.match(withNote.container.textContent ?? '', /I am on leave this week/, 'note is shown to every reviewer who sees the item')

    const withoutNote = render(<DelegationHistory delegations={[hop()]} />)
    assert.ok(!(withoutNote.container.textContent ?? '').includes('“'), 'no quote marks without a note')
  })

  it('shows a hand-off to a member who has since left', () => {
    const { container } = render(<DelegationHistory delegations={[hop({ toName: 'Former member' })]} />)
    assert.match(container.textContent ?? '', /delegated to Former member/, 'the chain keeps its shape after a departure')
  })
})

describe('delegate form', () => {
  const detailSrc = fs.readFileSync(path.join(dir, 'work-item-detail.tsx'), 'utf8')

  it('offers a person and an optional note, gated on canDelegate', () => {
    assert.match(detailSrc, /page\.canDelegate \? \(/, 'the form only renders for someone who may decide')
    assert.match(detailSrc, /<select[\s\S]*name="userId"[\s\S]*aria-label="Delegate to"/, 'person picker')
    assert.match(
      detailSrc,
      /<textarea[\s\S]*name="note"[\s\S]*maxLength=\{500\}[\s\S]*aria-label="Delegation note"/,
      'the note is optional and capped like the spine caps it',
    )
    assert.match(detailSrc, /delegateWorkItem\.bind\(null, page\.id\)/, 'submits the delegation action')
    assert.match(detailSrc, /<DelegationHistory delegations=\{page\.delegations\} \/>/, 'history shown on the item')
  })
})
