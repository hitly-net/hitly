import 'global-jsdom/register'
import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, render, screen } from '@testing-library/react'

/**
 * Project tabs (issue #234): Rules and Channels carry a "Planned" badge so
 * users are not misled into expecting behaviour that does not exist yet. The
 * tabs must stay navigable — the pages themselves carry the notice that says
 * what is live today, and hiding them would hide the only controls for rules
 * and channels that already affect live approvals.
 *
 * Run with: yarn workspace @hitly/app test
 */

import { ProjectTabs } from './project-tabs'

afterEach(() => cleanup())

function renderTabs() {
  render(<ProjectTabs projectId="prj_1" current="Items" />)
}

describe('ProjectTabs Planned badges (issue #234)', () => {
  it('badges exactly Rules and Channels, nothing else', () => {
    renderTabs()
    assert.equal(screen.getAllByText('Planned').length, 2, 'only Rules and Channels are Planned')
  })

  it('keeps both Planned tabs navigable to their pages', () => {
    renderTabs()
    assert.equal(screen.getByRole('link', { name: /^Rules/ }).getAttribute('href'), '/projects/prj_1/rules')
    assert.equal(screen.getByRole('link', { name: /^Channels/ }).getAttribute('href'), '/projects/prj_1/channels')
  })

  it('leaves the shipped tabs unbadged', () => {
    renderTabs()
    for (const label of ['Items', 'Config', 'Callbacks', 'People', 'Logs']) {
      const link = screen.getByRole('link', { name: label })
      assert.equal(link.textContent, label, `${label} must not carry a Planned badge`)
    }
  })
})
