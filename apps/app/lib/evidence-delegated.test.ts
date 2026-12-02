/**
 * Unit tests for the `delegated` evidence event: one hop of a reviewer-to-reviewer
 * hand-off recorded inside the signed `hitly.evidence.v1` chain (hitly#235).
 * Builder-level only: the DB spine for delegateApproval lives in
 * lib/approvals.spine.test.ts.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDelegatedEvent, normalizeDelegationNote, DELEGATION_NOTE_LIMIT } from './evidence'
import { hashEvidenceContent, type ApprovalEnvelope, type EvidenceEvent, type OriginRef } from '@hitly/core'

const envelope: ApprovalEnvelope = {
  action: { name: 'test-action', args: { amount: 100 } },
  allowedActions: { accept: true, reject: true, edit: false, respond: false, ignore: false, cancel: false },
}

const origin: OriginRef = {
  plugin: 'http',
  projectId: 'proj-123',
  runId: 'run-456',
  resumeHandle: {},
}

const actor = { kind: 'human' as const, id: 'user-alice', display: 'Alice Reviewer' }

/**
 * Content hash with the per-call volatile fields pinned, so two events built in
 * separate calls can be compared for what the *evidence content* actually differs by.
 */
async function pinnedHash(event: EvidenceEvent): Promise<string> {
  const clone = structuredClone(event)
  clone.event_id = 'evt-pinned'
  clone.occurred_at = '2026-01-01T00:00:00.000Z'
  if (clone.delegation) clone.delegation.delegated_at = clone.occurred_at
  clone.integrity.content_sha256 = ''
  return hashEvidenceContent(clone)
}

test('buildDelegatedEvent records the hand-off inside the chain', async () => {
  const event = await buildDelegatedEvent({
    approvalId: 'apr-789',
    envelope,
    origin,
    actor,
    byUserId: 'user-alice',
    fromUserId: 'user-bob',
    toUserId: 'user-carol',
    note: '  I am on leave this week  ',
    seq: 3,
    prevEventId: 'evt-002',
    prevContentSha256: 'beef1234',
  })

  assert.equal(event.event_type, 'delegated')
  assert.equal(event.seq, 3)
  assert.equal(event.approval_id, 'apr-789')
  assert.ok(event.delegation, 'delegation block should exist')
  assert.equal(event.delegation.to_user_id, 'user-carol')
  assert.equal(event.delegation.from_user_id, 'user-bob')
  assert.equal(event.delegation.by_user_id, 'user-alice')
  assert.equal(event.delegation.actor.kind, 'human')
  assert.equal(event.delegation.actor.id, 'user-alice')
  assert.equal(event.delegation.actor.display, 'Alice Reviewer')
  // The note is stored trimmed, not with the surrounding whitespace.
  assert.equal(event.delegation.note, 'I am on leave this week')
  assert.match(event.delegation.delegated_at, /^\d{4}-\d{2}-\d{2}T/)
  // Chain fields come from the caller; content is hashed over the whole event.
  assert.equal(event.integrity.alg, 'sha256')
  assert.equal(event.integrity.prev_event_id, 'evt-002')
  assert.equal(event.integrity.prev_content_sha256, 'beef1234')
  assert.match(event.integrity.content_sha256, /^[a-f0-9]{64}$/)
  assert.equal(
    event.integrity.content_sha256,
    await hashEvidenceContent(event),
    'content_sha256 must cover the delegation block',
  )
  // Host-sourced like `presented`: no reviewer oversight, no host->origin data.
  assert.equal(event.oversight, undefined)
  assert.equal((event as unknown as { data?: unknown }).data, undefined)
})

test('buildDelegatedEvent omits note and from_user_id when absent', async () => {
  const event = await buildDelegatedEvent({
    approvalId: 'apr-789',
    envelope,
    origin,
    actor,
    byUserId: 'user-alice',
    toUserId: 'user-carol',
    seq: 1,
  })

  assert.ok(event.delegation)
  assert.equal('note' in event.delegation, false, 'no note => key absent')
  assert.equal('from_user_id' in event.delegation, false, 'unassigned => key absent')
  assert.equal(event.delegation.to_user_id, 'user-carol')
  assert.equal(event.integrity.prev_event_id, undefined)
  assert.equal(event.integrity.prev_content_sha256, undefined)
})

test('blank, whitespace and control-character-only notes are omitted', async () => {
  for (const raw of ['', '   ', '\n\t ', '\u0000\u001f\u007f']) {
    const event = await buildDelegatedEvent({
      approvalId: 'apr-789',
      envelope,
      origin,
      actor,
      byUserId: 'user-alice',
      toUserId: 'user-carol',
      note: raw,
      seq: 2,
    })
    assert.ok(event.delegation)
    assert.equal('note' in event.delegation, false, `note ${JSON.stringify(raw)} must be omitted`)
  }
})

test('notes are normalized and capped, and different notes change the hash', async () => {
  assert.equal(normalizeDelegationNote('  keep  spaces  collapsed  '), 'keep spaces collapsed')
  assert.equal(normalizeDelegationNote('a\u0000b\u001fc\u007fd'), 'a b c d')
  assert.equal(normalizeDelegationNote('   '), undefined)
  assert.equal(normalizeDelegationNote(undefined), undefined)
  assert.equal(normalizeDelegationNote('x'.repeat(600))?.length, DELEGATION_NOTE_LIMIT)

  const withNoteA = await buildDelegatedEvent({
    approvalId: 'apr-789',
    envelope,
    origin,
    actor,
    byUserId: 'user-alice',
    toUserId: 'user-carol',
    note: 'review the billing change first',
    seq: 4,
    prevEventId: 'evt-003',
    prevContentSha256: 'aaaa',
  })
  const withNoteB = await buildDelegatedEvent({
    approvalId: 'apr-789',
    envelope,
    origin,
    actor,
    byUserId: 'user-alice',
    toUserId: 'user-carol',
    note: 'escalated after the second failure',
    seq: 4,
    prevEventId: 'evt-003',
    prevContentSha256: 'aaaa',
  })
  const withoutNote = await buildDelegatedEvent({
    approvalId: 'apr-789',
    envelope,
    origin,
    actor,
    byUserId: 'user-alice',
    toUserId: 'user-carol',
    seq: 4,
    prevEventId: 'evt-003',
    prevContentSha256: 'aaaa',
  })

  assert.notEqual(withNoteA.integrity.content_sha256, withNoteB.integrity.content_sha256)
  assert.notEqual(withNoteA.integrity.content_sha256, withoutNote.integrity.content_sha256)
  // Trailing whitespace is not evidence: only the normalized text is stored, so the
  // padded note is byte-identical to the trimmed one once the volatile fields
  // (event id, timestamps) are pinned.
  const padded = await buildDelegatedEvent({
    approvalId: 'apr-789',
    envelope,
    origin,
    actor,
    byUserId: 'user-alice',
    toUserId: 'user-carol',
    note: '  review the billing change first \n',
    seq: 4,
    prevEventId: 'evt-003',
    prevContentSha256: 'aaaa',
  })
  assert.equal(padded.delegation?.note, withNoteA.delegation?.note)
  assert.equal(await pinnedHash(padded), await pinnedHash(withNoteA))
  assert.notEqual(await pinnedHash(padded), await pinnedHash(withNoteB))
})

test('re-delegation chains linearly after the previous hand-off', async () => {
  const firstHop = await buildDelegatedEvent({
    approvalId: 'apr-789',
    envelope,
    origin,
    actor,
    byUserId: 'user-alice',
    toUserId: 'user-carol',
    seq: 2,
    prevEventId: 'evt-001',
    prevContentSha256: 'ffff',
  })
  const reDelegated = await buildDelegatedEvent({
    approvalId: 'apr-789',
    envelope,
    origin,
    actor: { kind: 'human', id: 'user-carol', display: 'Carol' },
    byUserId: 'user-carol',
    fromUserId: 'user-carol',
    toUserId: 'user-dan',
    seq: firstHop.seq + 1,
    prevEventId: firstHop.event_id,
    prevContentSha256: firstHop.integrity.content_sha256,
  })

  assert.equal(reDelegated.seq, 3)
  assert.equal(reDelegated.integrity.prev_event_id, firstHop.event_id)
  assert.equal(reDelegated.integrity.prev_content_sha256, firstHop.integrity.content_sha256)
  assert.equal(reDelegated.delegation?.from_user_id, 'user-carol')
  assert.equal(reDelegated.delegation?.to_user_id, 'user-dan')
  assert.notEqual(reDelegated.event_id, firstHop.event_id)
})
