import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CLOUD_BASE_URL,
  CLOUD_LABEL,
  decideIncomingLink,
  instanceConfigForUrl,
  isCloudUrl,
} from './config'

test('isCloudUrl: production cloud origin', () => {
  assert.equal(isCloudUrl('https://cloud.hitly.net'), true)
  assert.equal(isCloudUrl('https://cloud.hitly.net/'), true)
  assert.equal(isCloudUrl('cloud.hitly.net'), true)
})

test('isCloudUrl: self-hosted and non-https are not cloud', () => {
  assert.equal(isCloudUrl('https://hitly.acme.test'), false)
  assert.equal(isCloudUrl('http://cloud.hitly.net'), false)
})

test('instanceConfigForUrl: cloud URL gets the HITLy Cloud label', () => {
  assert.deepEqual(instanceConfigForUrl('https://cloud.hitly.net/'), {
    baseUrl: CLOUD_BASE_URL,
    label: CLOUD_LABEL,
  })
})

test('instanceConfigForUrl: self-hosted URL normalizes and labels by host', () => {
  assert.deepEqual(instanceConfigForUrl('hitly.acme.test/'), {
    baseUrl: 'https://hitly.acme.test',
    label: 'hitly.acme.test',
  })
  assert.deepEqual(instanceConfigForUrl('http://localhost:3000'), {
    baseUrl: 'http://localhost:3000',
    label: 'localhost:3000',
  })
})

test('decideIncomingLink: signed out with a link from another instance logs in there, never mismatches', () => {
  // Regression for hitly-net/hitly#251: after sign-out the stale stored
  // instance must not produce a "Different instance" dialog.
  const decision = decideIncomingLink({
    signedIn: false,
    signedBaseUrl: 'https://cloud.hitly.net',
    linkBaseUrl: 'https://hitly.acme.test',
  })
  assert.deepEqual(decision, { action: 'login', targetBaseUrl: 'https://hitly.acme.test' })
})

test('decideIncomingLink: signed out without a link instance keeps the stored instance', () => {
  const decision = decideIncomingLink({
    signedIn: false,
    signedBaseUrl: 'https://hitly.acme.test',
  })
  assert.deepEqual(decision, { action: 'login', targetBaseUrl: 'https://hitly.acme.test' })
})

test('decideIncomingLink: signed out with no instance at all has no target', () => {
  const decision = decideIncomingLink({ signedIn: false, signedBaseUrl: null })
  assert.deepEqual(decision, { action: 'login', targetBaseUrl: null })
})

test('decideIncomingLink: signed in on the same origin opens', () => {
  assert.deepEqual(
    decideIncomingLink({
      signedIn: true,
      signedBaseUrl: 'https://hitly.acme.test',
      linkBaseUrl: 'https://hitly.acme.test/',
    }),
    { action: 'open' },
  )
  assert.deepEqual(
    decideIncomingLink({
      signedIn: true,
      signedBaseUrl: 'https://hitly.acme.test',
      linkBaseUrl: 'https://hitly.acme.test/inbox/apr_1',
    }),
    { action: 'open' },
  )
})

test('decideIncomingLink: signed in on a different origin mismatches', () => {
  const decision = decideIncomingLink({
    signedIn: true,
    signedBaseUrl: 'https://cloud.hitly.net',
    linkBaseUrl: 'https://hitly.acme.test',
  })
  assert.deepEqual(decision, { action: 'mismatch', targetBaseUrl: 'https://hitly.acme.test' })
})

test('decideIncomingLink: signed in with a link that carries no instance opens', () => {
  assert.deepEqual(
    decideIncomingLink({ signedIn: true, signedBaseUrl: 'https://hitly.acme.test' }),
    { action: 'open' },
  )
})
