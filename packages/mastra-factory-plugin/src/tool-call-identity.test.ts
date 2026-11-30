import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  extractToolCallId,
  inputFingerprint,
  isUnusableToolCallId,
  stableStringify,
  syntheticNonceOf,
  syntheticToolCallId,
  SYNTHETIC_TOOL_CALL_PREFIX,
} from './tool-call-identity.ts'

test('extractToolCallId prefers the top-level field (historical contract)', () => {
  assert.equal(
    extractToolCallId({ toolCallId: 'tc-top', context: { toolCallId: 'tc-ctx' } }),
    'tc-top',
  )
})

test('extractToolCallId finds the id where the host actually carries it', () => {
  // Factory 0.30.0: afterToolCall hook context, real id at context.agent.toolCallId.
  assert.equal(
    extractToolCallId({ toolName: 'submit_plan', input: {}, context: { agent: { toolCallId: 'tc-agent' } } }),
    'tc-agent',
  )
  assert.equal(extractToolCallId({ context: { toolCallId: 'tc-ctx' } }), 'tc-ctx')
  assert.equal(
    extractToolCallId({ context: { toolCallId: 'tc-ctx', agent: { toolCallId: 'tc-agent' } } }),
    'tc-ctx',
  )
})

test('extractToolCallId rejects empty and non-string values', () => {
  assert.equal(extractToolCallId({ toolCallId: '' }), undefined)
  assert.equal(extractToolCallId({ toolCallId: 42 }), undefined)
  assert.equal(extractToolCallId({ context: { agent: { toolCallId: '' } } }), undefined)
  assert.equal(extractToolCallId({ context: null }), undefined)
  assert.equal(extractToolCallId(undefined), undefined)
  assert.equal(extractToolCallId('nope'), undefined)
  assert.equal(extractToolCallId({ context: { agent: 'stringy' } }), undefined)
})

test('stableStringify is key-order independent and distinguishes content', () => {
  assert.equal(stableStringify({ b: 1, a: 2 }), stableStringify({ a: 2, b: 1 }))
  assert.notEqual(stableStringify({ a: 2 }), stableStringify({ a: 3 }))
  // Undefined/function members are dropped; arrays keep positional holes as null.
  assert.equal(stableStringify({ a: undefined, b: () => 1 }), '{}')
  assert.equal(stableStringify({ a: [undefined, 1] }), '{"a":[null,1]}')
})

test('stableStringify returns undefined for non-serializable roots', () => {
  assert.equal(stableStringify(() => 1), undefined)
  assert.equal(stableStringify(BigInt(1)), undefined)
  const circular: Record<string, unknown> = {}
  circular.self = circular
  assert.equal(stableStringify(circular), undefined)
})

test('inputFingerprint is deterministic and input-sensitive', () => {
  const a = inputFingerprint({ plan: 'x', path: '.artifacts/plans/issue-225.md' })
  const b = inputFingerprint({ path: '.artifacts/plans/issue-225.md', plan: 'x' })
  const c = inputFingerprint({ plan: 'y', path: '.artifacts/plans/issue-225.md' })
  assert.ok(a && b && c)
  assert.equal(a, b)
  assert.notEqual(a, c)
  assert.equal(inputFingerprint(() => 1), undefined)
})

test('synthetic ids are prefixed, deterministic per fingerprint+nonce, unique per nonce', () => {
  const one = syntheticToolCallId('deadbeef', 1)
  assert.ok(one.startsWith(SYNTHETIC_TOOL_CALL_PREFIX))
  assert.equal(one, syntheticToolCallId('deadbeef', 1))
  assert.notEqual(one, syntheticToolCallId('deadbeef', 2))
  assert.notEqual(one, syntheticToolCallId('cafe', 1))
  assert.equal(syntheticNonceOf(one), 1)
  assert.equal(syntheticNonceOf('tc-real'), undefined)
})

test('isUnusableToolCallId flags synthetic, legacy unknown, and missing ids only', () => {
  assert.equal(isUnusableToolCallId(undefined), true)
  assert.equal(isUnusableToolCallId(''), true)
  assert.equal(isUnusableToolCallId('unknown'), true)
  assert.equal(isUnusableToolCallId(syntheticToolCallId('ff', 1)), true)
  assert.equal(isUnusableToolCallId('tc-real'), false)
})
