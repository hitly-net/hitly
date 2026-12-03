import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// The release facts (one product version across every surface, a changelog
// section for it, no stale status labels in what we publish) are checked by
// scripts/check-release-consistency.mjs. Running it here means CI checks them
// wherever the suite runs, instead of depending on a step that can drift from
// the script. `yarn check:release` runs the same script by hand before tagging.
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))

test('the release consistency guard passes', () => {
  const result = spawnSync(process.execPath, ['scripts/check-release-consistency.mjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, `release guard failed:\n${result.stdout}${result.stderr}`)
  assert.match(result.stdout, /all release consistency checks passed/)
})
