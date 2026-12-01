import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  cbTokenMatches,
  createMemoryCbTokenStore,
  DEFAULT_CB_TOKEN_MAX,
  hashCbToken,
} from './cb-tokens.ts'

test('hashCbToken is a stable SHA-256 hex digest', () => {
  const token = randomBytes(32).toString('hex')
  const hash = hashCbToken(token)
  assert.match(hash, /^[0-9a-f]{64}$/)
  assert.equal(hash, hashCbToken(token), 'hashing is deterministic')
  assert.notEqual(hash, hashCbToken(token + 'x'))
})

test('cbTokenMatches compares the presented bearer to the stored hash', () => {
  const token = randomBytes(32).toString('hex')
  assert.equal(cbTokenMatches(token, hashCbToken(token)), true)
  assert.equal(cbTokenMatches('wrong', hashCbToken(token)), false)
  assert.equal(cbTokenMatches(token, null), false)
  assert.equal(cbTokenMatches(token, undefined), false)
  assert.equal(cbTokenMatches(token, ''), false)
  assert.equal(cbTokenMatches('', hashCbToken(token)), false)
  // Non-hex or short stored values never match and never throw.
  assert.equal(cbTokenMatches(token, 'not-hex'), false)
  assert.equal(cbTokenMatches(token, hashCbToken(token).slice(0, 32)), false)
})

test('memory store remembers, looks up, and forgets by approval id', async () => {
  const store = createMemoryCbTokenStore()
  const token = randomBytes(32).toString('hex')
  assert.equal(await store.lookupHash('apv_1'), null)
  await store.remember('apv_1', hashCbToken(token))
  assert.equal(await store.lookupHash('apv_1'), hashCbToken(token))
  assert.equal(cbTokenMatches(token, await store.lookupHash('apv_1')), true)
  await store.forget('apv_1')
  assert.equal(await store.lookupHash('apv_1'), null)
})

test('memory store evicts the oldest entry beyond capacity, reads refresh recency', async () => {
  const store = createMemoryCbTokenStore(3)
  await store.remember('a', 'aa')
  await store.remember('b', 'bb')
  await store.remember('c', 'cc')
  // Reading `a` refreshes it, so inserting `d` evicts `b` instead.
  await store.lookupHash('a')
  await store.remember('d', 'dd')
  assert.equal(await store.lookupHash('a'), 'aa')
  assert.equal(await store.lookupHash('b'), null)
  assert.equal(await store.lookupHash('c'), 'cc')
  assert.equal(await store.lookupHash('d'), 'dd')
  assert.equal(DEFAULT_CB_TOKEN_MAX, 2000)
})
