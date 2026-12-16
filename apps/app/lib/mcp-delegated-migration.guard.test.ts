/**
 * S4 + kind↔prefix constraint: migration 0024 backfills before the
 * NOT VALID / VALIDATE constraint (Test security guard #5).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const SQL = readFileSync(
  path.join(path.dirname(new URL(import.meta.url).pathname), '../../../packages/db/drizzle/0024_mcp_delegated_api_keys.sql'),
  'utf8',
)

test('0024 backfills key_mcp_ rows to mcp_delegated before the kind↔prefix check', () => {
  const backfillAt = SQL.indexOf(`UPDATE "project_api_keys" SET "kind" = 'mcp_delegated' WHERE "id" LIKE 'key_mcp_%'`)
  const constraintAt = SQL.indexOf('project_api_keys_kind_id_prefix_check')
  assert.ok(backfillAt >= 0, 'backfill UPDATE present')
  assert.ok(constraintAt > backfillAt, 'constraint lands after backfill')
})

test('0024 adds kind↔prefix check as NOT VALID then VALIDATE (safe for existing rows)', () => {
  assert.match(SQL, /ADD CONSTRAINT "project_api_keys_kind_id_prefix_check"[\s\S]*NOT VALID/)
  assert.match(SQL, /VALIDATE CONSTRAINT "project_api_keys_kind_id_prefix_check"/)
})

test('0024 seeds mcp_delegated_connections for every plan', () => {
  for (const plan of ['self-hosted', 'solo', 'pro', 'team', 'enterprise']) {
    assert.match(SQL, new RegExp(`\\('${plan}', 'mcp_delegated_connections'`))
  }
})
