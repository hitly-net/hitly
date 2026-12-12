#!/usr/bin/env node
/**
 * Publish the `@hitly/*` SDK packages to npm. Run from the repo root:
 *
 *   yarn build:sdk && node scripts/publish-sdk-packages.mjs [--dry-run] [--no-provenance]
 *
 * `changeset publish` cannot do this for us: it shells out through the workspace
 * package manager, and Changesets refuses to publish from Yarn Classic — which is what
 * this repository uses. `changeset version` still owns *what* gets released (versions,
 * changelogs, changeset removal); this script owns getting the built packages onto the
 * registry, which is plain `npm publish` work:
 *
 *   - a version that is already on the registry is skipped, so a re-run after a partial
 *     or failed release finishes the job instead of failing on E409;
 *   - `--provenance` is added by default, because an unattested release is one a
 *     consumer cannot verify. It needs the OIDC token a GitHub-hosted runner provides,
 *     so pass `--no-provenance` for a local rehearsal (it would fail anyway).
 *
 * Authentication comes from the environment: npm reads `NODE_AUTH_TOKEN` via the
 * `.npmrc` that `actions/setup-node` writes. With no token configured, npm uses the
 * package's Trusted Publisher instead. Nothing here reads or prints credentials.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SDK_PACKAGES, workspacePackages } from './sdk-packages.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Yarn 1 exports `npm_config_registry=https://registry.yarnpkg.com` to everything it
// spawns (`yarn publish:sdk` included), and npm honours that variable ahead of its own
// default — so an unpinned `npm publish` targets the yarn registry and dies with
// ENEEDAUTH, because the release credential is scoped to registry.npmjs.org. Pin the
// registry on every npm we spawn, via both the CLI flag and the env var, so neither
// route can inherit a different registry. The CLI flag wins even if a user-level
// .npmrc sets `registry=`; the env override covers npm subcommands that ignore it.
const NPM_REGISTRY = 'https://registry.npmjs.org/'
const NPM_ENV = { ...process.env, npm_config_registry: NPM_REGISTRY }

const args = process.argv.slice(2)
const DRY_RUN = args.includes('--dry-run')
const PROVENANCE = !args.includes('--no-provenance')

if (args.some((arg) => !['--dry-run', '--no-provenance'].includes(arg))) {
  console.error(`unknown argument: ${args.find((arg) => !['--dry-run', '--no-provenance'].includes(arg))}`)
  console.error('usage: node scripts/publish-sdk-packages.mjs [--dry-run] [--no-provenance]')
  process.exit(1)
}

const failures = []
const step = (message) => console.log(`  …    ${message}`)
const ok = (message) => console.log(`  ok   ${message}`)
const skipped = (message) => console.log(`  skip ${message}`)
const fail = (message) => {
  failures.push(message)
  console.log(`  FAIL ${message}`)
}

function run(command, commandArgs, cwd, label) {
  const result = spawnSync(command, commandArgs, { cwd, encoding: 'utf8', stdio: 'pipe', env: NPM_ENV })
  if (result.error) {
    fail(`${label} could not run: ${result.error.message}`)
    return { output: '', failed: true }
  }
  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
    fail(`${label} exited ${result.status}${output ? `\n${output.split('\n').slice(-20).join('\n')}` : ''}`)
    return { output, failed: true }
  }
  return { output: result.stdout ?? '', failed: false }
}

/** True when this exact name@version already exists on the registry. */
function alreadyPublished(name, version) {
  const result = spawnSync('npm', ['view', `${name}@${version}`, 'version', '--json', `--registry=${NPM_REGISTRY}`], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: 'pipe',
    env: NPM_ENV,
  })
  if (result.error) {
    fail(`could not ask the registry about ${name}@${version}: ${result.error.message}`)
    return null
  }
  // npm view exits non-zero for a missing package or version, and prints E404 JSON.
  if (result.status !== 0) {
    const message = `${result.stderr ?? ''}${result.stdout ?? ''}`
    if (/E404/.test(message)) return false
    fail(`unexpected registry error for ${name}@${version}: ${message.trim().split('\n').slice(0, 3).join(' ')}`)
    return null
  }
  try {
    return JSON.parse(result.stdout) === version
  } catch {
    fail(`could not read the registry answer for ${name}@${version}: ${result.stdout.trim().split('\n')[0]}`)
    return null
  }
}

const packages = workspacePackages(ROOT, fail)
const queue = []
for (const name of SDK_PACKAGES) {
  const entry = packages.get(name)
  if (!entry) {
    fail(`${name} is listed as an npm package but is not a workspace package`)
    continue
  }
  const { version } = entry.manifest
  if (!/^\d+\.\d+\.\d+$/.test(String(version))) {
    fail(`${name} version ${JSON.stringify(version)} is not x.y.z — run \`yarn version-packages\` first`)
    continue
  }
  const entryFile = entry.manifest.exports?.['.']?.default ?? entry.manifest.exports?.['.']
  if (typeof entryFile !== 'string' || !existsSync(join(ROOT, entry.dir, entryFile))) {
    fail(`${name} is missing ${entryFile ?? 'its entry point'} — run \`yarn build:sdk\` first`)
    continue
  }
  queue.push({ name, dir: join(ROOT, entry.dir), version })
}

console.log(`sdk package publish${DRY_RUN ? ' (dry run)' : ''}${PROVENANCE ? '' : ' (no provenance)'}`)
if (failures.length > 0) {
  console.error(`\n${failures.length} publish check(s) failed`)
  process.exit(1)
}

let published = 0
for (const { name, dir, version } of queue) {
  step(`${name}@${version}`)
  const exists = alreadyPublished(name, version)
  if (exists === null) continue
  if (exists) {
    skipped(`${name}@${version} is already on the registry`)
    continue
  }
  const publishArgs = ['publish', '--access', 'public', `--registry=${NPM_REGISTRY}`]
  if (PROVENANCE) publishArgs.push('--provenance')
  if (DRY_RUN) publishArgs.push('--dry-run')
  const result = run('npm', publishArgs, dir, `npm publish ${name}@${version}`)
  if (!result.failed) {
    published += 1
    ok(`${name}@${version}${DRY_RUN ? ' validated (dry run)' : ' published'}`)
  }
}

if (failures.length > 0) {
  console.error(`\n${failures.length} publish check(s) failed`)
  if (published > 0) console.error(`${published} package(s) did publish — re-run to finish the release`)
  process.exit(1)
}
ok(
  `${published} ${DRY_RUN ? 'validated' : 'published'}, ${queue.length - published} already on the registry`,
)
console.log('all sdk publish steps completed')
