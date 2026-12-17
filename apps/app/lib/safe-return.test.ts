/**
 * Tests for the shared post-login return-URL validator (hitly#353 / hitly#367).
 * Run with: yarn test
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { safeReturnPath } from './safe-return'

const ACCEPTED = [
  '/inbox',
  '/',
  '/inbox?workspaceId=abc123',
  '/inbox/42?focus=notes',
  '/api/v1/oauth/authorize?response_type=code&client_id=x&state=1',
  '/search?q=hello%20world',
  '/settings/workspace?tab=members#people',
  // Harmless dot-segment forms stay accepted; value returned unchanged.
  '/./inbox',
  '/a/../inbox',
  '/inbox/..',
]

for (const path of ACCEPTED) {
  test(`accepts same-site path ${path}`, () => {
    assert.equal(safeReturnPath(path), path)
  })
}

const REJECTED: Array<[string, unknown]> = [
  ['absolute https URL', 'https://evil.example/x'],
  ['absolute http URL', 'http://evil.example'],
  ['protocol-relative', '//evil.example'],
  ['backslash host form /\\host', '/\\evil.example'],
  ['leading-backslash form \\/host', '\\/evil.example'],
  ['encoded protocol-relative %2f%2f', '/%2f%2fevil.example'],
  ['encoded protocol-relative upper %2F%2F', '/%2F%2Fevil.example'],
  ['encoded double backslash %5c', '/%5c%5cevil.example'],
  ['encoded single backslash %5C', '/%5Cevil.example'],
  ['double-encoded %252f%252f', '/%252f%252fevil.example'],
  ['javascript scheme', 'javascript:alert(1)'],
  ['javascript scheme encoded', '/%6a%61vascript:alert(1)'],
  ['data scheme', 'data:text/html,hi'],
  ['no leading slash', 'inbox'],
  ['bare scheme-ish', '://evil.example'],
  ['CR injection', '/inbox\r\nSet-Cookie: a=b'],
  ['LF injection', '/inbox\nLocation: //evil.example'],
  ['tab prefix', '\t//evil.example'],
  ['null byte', '/inbox\u0000'],
  ['over-long value', '/' + 'a'.repeat(2048)],
  ['empty string', ''],
  ['whitespace only', '   '],
  ['login page (loop guard)', '/login'],
  ['login subpath (loop guard)', '/login/mfa'],
  ['login with query (loop guard)', '/login?next=/inbox'],
  ['null', null],
  ['undefined', undefined],
  ['number', 42],
  ['object', { path: '/inbox' }],
  ['array', ['/inbox']],
  ['boolean', true],
  // Dot-segment forms that normalise to //host (hitly#367 §6).
  ['dot-segment //host /..//evil.example', '/..//evil.example'],
  ['encoded dot-segment /%2e%2e//evil.example', '/%2e%2e//evil.example'],
  ['dot-segment /a/..//evil', '/a/..//evil'],
  ['encoded slash after dot /.%2f/evil', '/.%2f/evil'],
  ['dot-segment /inbox/..//evil', '/inbox/..//evil'],
  // Login loop guard on the normalised path (hitly#367 §6).
  ['normalised login /./login', '/./login'],
  ['normalised login /%2e%2e/login', '/%2e%2e/login'],
  ['normalised login /a/../login', '/a/../login'],
]

for (const [name, value] of REJECTED) {
  test(`rejects ${name}`, () => {
    assert.equal(safeReturnPath(value), undefined)
  })
}

// Query and fragment variants of the §6 hostile forms must also fail.
for (const base of [
  '/..//evil.example',
  '/%2e%2e//evil.example',
  '/a/..//evil',
  '/.%2f/evil',
  '/inbox/..//evil',
  '/./login',
  '/%2e%2e/login',
  '/a/../login',
]) {
  test(`rejects ${base} with query`, () => {
    assert.equal(safeReturnPath(`${base}?x=1`), undefined)
  })
  test(`rejects ${base} with fragment`, () => {
    assert.equal(safeReturnPath(`${base}#x`), undefined)
  })
}

test('over-long boundary: exactly 2048 chars is accepted', () => {
  const value = '/' + 'a'.repeat(2047)
  assert.equal(value.length, 2048)
  assert.equal(safeReturnPath(value), value)
})

test('backslash inside a query value is rejected', () => {
  assert.equal(safeReturnPath('/inbox?x=%5c%5cevil.example'), undefined)
  assert.equal(safeReturnPath('/inbox?x=\\evil.example'), undefined)
})

test('safe values are returned unchanged, not normalised', () => {
  const value = '/inbox?a=1&b=%20two'
  assert.equal(safeReturnPath(value), value)
  assert.equal(safeReturnPath('/./inbox'), '/./inbox')
  assert.equal(safeReturnPath('/a/../inbox'), '/a/../inbox')
})

test('accepts /login/../inbox (normalises past the login loop guard)', () => {
  // Dot-segments resolve to /inbox before the /login loop guard runs.
  assert.equal(safeReturnPath('/login/../inbox'), '/login/../inbox')
})
