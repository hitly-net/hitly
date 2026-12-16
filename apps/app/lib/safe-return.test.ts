/**
 * Tests for the shared post-login return-URL validator (hitly#353).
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
]

for (const [name, value] of REJECTED) {
  test(`rejects ${name}`, () => {
    assert.equal(safeReturnPath(value), undefined)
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
})

// hitly#367 §6: forms that resolve to a host-escaping or login path only
// after dot-segment normalisation must be rejected, whether the dot segments
// are spelled raw, percent-encoded, or followed by query/fragment.
const DOT_SEGMENT_HOSTILE = [
  '/..//evil.example',
  '/%2e%2e//evil.example',
  '/a/..//evil',
  '/.%2f/evil',
  '/inbox/..//evil',
  '/./login',
  '/%2e%2e/login',
  '/a/../login',
]

for (const base of DOT_SEGMENT_HOSTILE) {
  for (const suffix of ['', '?x=1', '#x']) {
    const value = `${base}${suffix}`
    test(`rejects dot-segment form ${value}`, () => {
      assert.equal(safeReturnPath(value), undefined)
    })
  }
}

// Harmless dot segments stay accepted — and are still returned unchanged.
const DOT_SEGMENT_HARMLESS = ['/./inbox', '/a/../inbox', '/inbox/..']

for (const value of DOT_SEGMENT_HARMLESS) {
  test(`accepts harmless dot-segment path ${value}`, () => {
    assert.equal(safeReturnPath(value), value)
  })
}
