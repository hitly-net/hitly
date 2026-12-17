#!/usr/bin/env node
/**
 * Regression coverage for scripts/publish-sdk-packages.mjs.
 *
 * The bug this guards: Yarn 1 exports `npm_config_registry=https://registry.yarnpkg.com`
 * to everything `yarn publish:sdk` spawns, and an unpinned `npm publish`/`npm view`
 * honours it — the release then targets the yarn registry and fails with ENEEDAUTH,
 * because the credential is scoped to registry.npmjs.org. (The CI dry run never caught
 * it because `npm publish --dry-run` does not authenticate.)
 *
 * These tests run the real script end to end against a throwaway workspace: a fake
 * `npm` on PATH records the argv and `npm_config_registry` of every invocation, and the
 * parent environment is poisoned with the yarn registry exactly as `yarn publish:sdk`
 * would deliver it. Every spawned npm must still land on registry.npmjs.org, via both
 * the `--registry=` flag and its own environment.
 *
 * Dependency-free: node:test, node:child_process, node:fs only.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { SDK_PACKAGES } from './sdk-packages.mjs'

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url))
const REGISTRY = 'https://registry.npmjs.org/'
const YARN_REGISTRY = 'https://registry.yarnpkg.com'
const VERSION = '1.2.3'

/** The fake npm: logs each invocation, then plays the part of the registry. */
const FAKE_NPM = `#!/usr/bin/env node
const fs = require('node:fs')
const [command, ...rest] = process.argv.slice(2)
fs.appendFileSync(process.env.HITLY_FAKE_NPM_LOG, JSON.stringify({
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  npm_config_registry: process.env.npm_config_registry ?? null,
}) + '\\n')
if (command === 'view') {
  const published = (process.env.HITLY_FAKE_NPM_PUBLISHED ?? '').split(',').filter(Boolean)
  if (published.includes(rest[0])) {
    process.stdout.write(JSON.stringify(rest[0].slice(rest[0].lastIndexOf('@') + 1)))
    process.exit(0)
  }
  process.stderr.write('npm error code E404\\nnpm error 404 not found\\n')
  process.exit(1)
}
if (command === 'publish') {
  if (process.env.HITLY_FAKE_NPM_FAIL) {
    process.stderr.write('npm error code ENEEDAUTH\\nnpm error need auth\\n')
    process.exit(1)
  }
  process.exit(0)
}
process.exit(0)
`

/**
 * A minimal workspace holding the SDK packages, in the shape the publish script
 * expects: a valid x.y.z version and the exports['.'].default entry point on disk.
 *
 * @param {{ scriptPath?: string }} [options] scriptPath overrides which copy of the
 *   publish script runs (used to prove the test fails without the registry pin)
 */
function makeFixture({ scriptPath } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hitly-publish-test-'))
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  const binDir = join(dir, 'bin')
  mkdirSync(binDir)
  writeFileSync(join(dir, 'scripts', 'sdk-packages.mjs'), readFileSync(join(SCRIPTS_DIR, 'sdk-packages.mjs'), 'utf8'))
  writeFileSync(
    join(dir, 'scripts', 'publish-sdk-packages.mjs'),
    readFileSync(scriptPath ?? join(SCRIPTS_DIR, 'publish-sdk-packages.mjs'), 'utf8'),
  )
  const fakeNpm = join(binDir, 'npm')
  writeFileSync(fakeNpm, FAKE_NPM)
  chmodSync(fakeNpm, 0o755)
  for (const name of SDK_PACKAGES) {
    const pkgDir = join(dir, 'packages', name.replace('@hitly/', ''))
    mkdirSync(join(pkgDir, 'dist'), { recursive: true })
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({
        name,
        version: VERSION,
        publishConfig: { access: 'public' },
        files: ['dist', 'README.md'],
        exports: { '.': { default: './dist/index.js' } },
      }),
    )
    writeFileSync(join(pkgDir, 'dist', 'index.js'), 'export {}\n')
  }
  return { dir, binDir }
}

/** Run the publish script the way `yarn publish:sdk` would: poisoned registry env. */
function runPublish(fixture, { env = {}, args = [] } = {}) {
  const log = join(fixture.dir, 'npm-calls.jsonl')
  const result = spawnSync(process.execPath, [join(fixture.dir, 'scripts', 'publish-sdk-packages.mjs'), ...args], {
    cwd: fixture.dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fixture.binDir}:${process.env.PATH}`,
      npm_config_registry: YARN_REGISTRY,
      HITLY_FAKE_NPM_LOG: log,
      ...env,
    },
  })
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []
  return { ...result, calls }
}

function assertPinnedToNpmjs(calls) {
  assert.ok(calls.length > 0, 'the script invoked npm at all')
  for (const call of calls) {
    const label = `npm ${call.argv.join(' ')}`
    assert.ok(['view', 'publish'].includes(call.argv[0]), `${label}: unexpected npm subcommand`)
    assert.equal(call.npm_config_registry, REGISTRY, `${label}: spawned with a non-npmjs registry env`)
    assert.ok(call.argv.includes(`--registry=${REGISTRY}`), `${label}: missing the pinned --registry flag`)
  }
}

test('every npm spawned by the publish script targets registry.npmjs.org', () => {
  const fixture = makeFixture()
  const { status, stdout, calls } = runPublish(fixture)

  assert.equal(status, 0, `publish script failed:\n${stdout}`)
  assert.deepEqual(
    calls.map((call) => call.argv[0]),
    SDK_PACKAGES.flatMap(() => ['view', 'publish']),
    'each package is checked on the registry and then published, in SDK_PACKAGES order',
  )
  assertPinnedToNpmjs(calls)
  for (const name of SDK_PACKAGES) {
    const pkgDir = join(fixture.dir, 'packages', name.replace('@hitly/', ''))
    assert.ok(
      calls.some((call) => call.argv[0] === 'view' && call.argv[1] === `${name}@${VERSION}`),
      `${name}@${VERSION} was checked on the registry`,
    )
    assert.ok(
      calls.some((call) => call.argv[0] === 'publish' && call.cwd === pkgDir),
      `${name}@${VERSION} was published from its package directory`,
    )
  }
  assert.match(stdout, /all sdk publish steps completed/)
})

test('a version already on the registry is skipped, still registry-pinned', () => {
  const fixture = makeFixture()
  const published = `${SDK_PACKAGES[0]}@${VERSION}`
  const { status, stdout, calls } = runPublish(fixture, { env: { HITLY_FAKE_NPM_PUBLISHED: published } })

  assert.equal(status, 0, `publish script failed:\n${stdout}`)
  assertPinnedToNpmjs(calls)
  assert.ok(stdout.includes(`skip ${published} is already on the registry`), `${published} reported as skipped`)
  const publishedDir = join(fixture.dir, 'packages', SDK_PACKAGES[0].replace('@hitly/', ''))
  assert.ok(
    !calls.some((call) => call.argv[0] === 'publish' && call.cwd === publishedDir),
    'the already-published package was not republished',
  )
  assert.equal(calls.filter((call) => call.argv[0] === 'publish').length, SDK_PACKAGES.length - 1)
  assert.ok(stdout.includes(`${SDK_PACKAGES.length - 1} published, 1 already on the registry`))
})

test('a failing npm publish fails the script (exit 1)', () => {
  const fixture = makeFixture()
  const { status, stdout, calls } = runPublish(fixture, { env: { HITLY_FAKE_NPM_FAIL: '1' } })

  assert.equal(status, 1, 'a rejected publish must exit non-zero')
  assertPinnedToNpmjs(calls)
  assert.match(stdout, /FAIL npm publish/)
})

test('dry-run still pins every spawned npm to registry.npmjs.org', () => {
  const fixture = makeFixture()
  const { status, calls } = runPublish(fixture, { args: ['--dry-run', '--no-provenance'] })

  assert.equal(status, 0, 'dry run failed')
  assertPinnedToNpmjs(calls)
  assert.ok(calls.every((call) => call.argv[0] !== 'publish' || call.argv.includes('--dry-run')))
})
