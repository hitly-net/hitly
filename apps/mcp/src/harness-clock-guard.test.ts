import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

/**
 * Time-bomb guard (issue #342).
 *
 * startHarness() pins the MCP ToolContext clock to FIXED_NOW while the app
 * side of a test runs on the real clock. A test that builds a caller-supplied
 * deadline from the real clock (new Date(Date.now() + …)) and sends it through
 * MCP is fine until real time drifts more than the 30-day cap past FIXED_NOW —
 * then resolveDeadline rejects every deadline and the test rots silently
 * until it explodes on some future morning.
 *
 * Rule: a test file that both drives the harness and constructs
 * Date.now()-derived Dates must pass `now:` to every startHarness() call, so
 * the MCP clock matches the one the deadlines were built from.
 *
 * The sentinels below are assembled from fragments so this file never matches
 * its own scan.
 */

const BOMB = 'new ' + 'Date(Date.now()'
const HARNESS_CALL = 'startHarness' + '('
const NOW_AT_CALL = /(^|[^.\w])now\s*:/
// A startHarness({...}) call site must mention `now:` within this many chars
// of the opening paren. Comfortably larger than any current call site.
const CALL_WINDOW = 800

function repoRoot(): string {
  let dir = fileURLToPath(new URL('.', import.meta.url))
  while (!existsSync(join(dir, '.git'))) {
    const parent = join(dir, '..')
    assert.notEqual(parent, dir, 'could not locate repository root')
    dir = parent
  }
  return dir
}

function testFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) testFiles(path, out)
    else if (/\.test\.tsx?$/.test(entry.name)) out.push(path)
  }
  return out
}

test('harness-driven tests never build deadlines from a clock the harness does not share', () => {
  const root = repoRoot()
  const files = [...testFiles(join(root, 'apps', 'app')), ...testFiles(join(root, 'apps', 'mcp', 'src'))]
  assert.ok(files.length > 20, `scan found only ${files.length} test files — check the roots`)

  const offenders: string[] = []
  const self = fileURLToPath(import.meta.url)
  for (const file of files) {
    if (file === self) continue // this file quotes the sentinels it scans for
    const text = readFileSync(file, 'utf8')
    if (!text.includes(BOMB) || !text.includes(HARNESS_CALL)) continue
    let index = -1
    while ((index = text.indexOf(HARNESS_CALL, index + 1)) !== -1) {
      const window = text.slice(index, index + CALL_WINDOW)
      if (!NOW_AT_CALL.test(window)) {
        const line = text.slice(0, index).split('\n').length
        offenders.push(`${file.replace(root + '/', '')}:${line}`)
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `startHarness() call(s) use the fixed default clock while the file builds Dates from the real clock: ${offenders.join(', ')}. ` +
      'Pass `now: () => Date.now()` to startHarness (see the option doc in apps/mcp/src/test-helpers.ts), ' +
      'or build the deadlines from FIXED_NOW instead.',
  )
})
