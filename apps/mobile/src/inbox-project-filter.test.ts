import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ALL_PROJECTS_LABEL,
  inboxFilterControlLabel,
  inboxFilterLabel,
  isStaleInboxProjectFilter,
  parseInboxProjectId,
  resolveInboxProjectFilter,
} from './inbox-project-filter'

const projects = [
  { id: 'p1', name: 'Billing bot' },
  { id: 'p2', name: 'Website' },
]

test('parseInboxProjectId: plain string passes through', () => {
  assert.equal(parseInboxProjectId('p1'), 'p1')
})

test('parseInboxProjectId: non-strings become undefined', () => {
  assert.equal(parseInboxProjectId(undefined), undefined)
  assert.equal(parseInboxProjectId(null), undefined)
  assert.equal(parseInboxProjectId(42), undefined)
  assert.equal(parseInboxProjectId({ id: 'p1' }), undefined)
})

test('parseInboxProjectId: empty and whitespace become undefined', () => {
  assert.equal(parseInboxProjectId(''), undefined)
  assert.equal(parseInboxProjectId('   '), undefined)
})

test('resolveInboxProjectFilter: nothing stored resolves to All projects', () => {
  assert.equal(resolveInboxProjectFilter(undefined, projects), undefined)
})

test('resolveInboxProjectFilter: stored id in the visible list is kept', () => {
  assert.equal(resolveInboxProjectFilter('p2', projects), 'p2')
})

test('resolveInboxProjectFilter: deleted persisted project falls back to All projects', () => {
  assert.equal(resolveInboxProjectFilter('gone', projects), undefined)
})

test('resolveInboxProjectFilter: unloaded list never filters (no flash of a wrong list)', () => {
  assert.equal(resolveInboxProjectFilter('p1', null), undefined)
})

test('isStaleInboxProjectFilter: stale only when the list loaded and lost the id', () => {
  assert.equal(isStaleInboxProjectFilter('gone', projects), true)
  assert.equal(isStaleInboxProjectFilter('p1', projects), false)
  assert.equal(isStaleInboxProjectFilter(undefined, projects), false)
  assert.equal(isStaleInboxProjectFilter('p1', null), false)
})

test('inboxFilterLabel: project and All projects forms', () => {
  assert.equal(inboxFilterLabel('Acme', 'Billing bot'), 'Acme · Billing bot')
  assert.equal(inboxFilterLabel("Derek's personal space", null), "Derek's personal space · All projects")
  // An unknown persisted project must not print a stale name.
  assert.equal(inboxFilterLabel('Acme', undefined), 'Acme · All projects')
})

test('inboxFilterControlLabel: names control and both active values', () => {
  assert.equal(inboxFilterControlLabel('Acme', 'Billing bot'), 'Inbox filter, Acme, Billing bot')
  assert.equal(
    inboxFilterControlLabel('Acme', null),
    `Inbox filter, Acme, ${ALL_PROJECTS_LABEL}`,
  )
})
