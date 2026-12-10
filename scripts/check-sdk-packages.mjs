#!/usr/bin/env node
/**
 * SDK packaging guard. Run from the repo root (or via `yarn check:packages`):
 *
 *   node scripts/check-sdk-packages.mjs
 *
 * The `@hitly/*` packages in `SDK_PACKAGES` are published to npm, so their
 * manifests are public API: a package that points `exports` at `src/`, keeps
 * `"private": true`, or depends on a workspace sibling through `"*"` publishes
 * something nobody can install. This guard checks that shape offline, before a
 * release workflow ever runs `changeset publish`.
 *
 * Everything else in the workspace must stay `"private": true` — apps, the
 * database, UI, mail, and the examples are not npm products.
 *
 * It also polices `.changeset/`: `changeset version` aborts on a changeset that mixes
 * published packages with ones it skips, or on one naming a package that no longer
 * exists, so a release would fail at the last step rather than at review time.
 *
 * Exit code is non-zero with a list of failures. `--root <dir>` checks another
 * tree, which is what the tests in this directory use.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SDK_PACKAGES, workspacePackages } from './sdk-packages.mjs'

const rootFlag = process.argv.indexOf('--root')
const ROOT =
  rootFlag !== -1 && process.argv[rootFlag + 1]
    ? process.argv[rootFlag + 1]
    : join(dirname(fileURLToPath(import.meta.url)), '..')

const failures = []
const ok = (message) => console.log(`  ok   ${message}`)
const fail = (message) => {
  failures.push(message)
  console.log(`  FAIL ${message}`)
}

/** `^0.1.0` style range against a concrete version, caret semantics for 0.x. */
function satisfies(range, version) {
  const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range)
  const [major, minor, patch] = version.split('.').map(Number)
  if (!caret) return false
  const [wantMajor, wantMinor, wantPatch] = caret.slice(1).map(Number)
  if ([major, minor, patch].some((part) => Number.isNaN(part))) return false
  if (major !== wantMajor) return false
  if (wantMajor === 0 && minor !== wantMinor) return false
  if (major > wantMajor || minor > wantMinor) return true
  return patch >= wantPatch
}

function checkExports(name, manifest) {
  const exports = manifest.exports
  if (!exports || typeof exports !== 'object') {
    fail(`${name} must declare an "exports" map pointing at ./dist`)
    return
  }
  const targets = []
  const collect = (value) => {
    if (typeof value === 'string') targets.push(value)
    else if (value && typeof value === 'object') Object.values(value).forEach(collect)
  }
  collect(exports)
  if (targets.length === 0) {
    fail(`${name} "exports" declares no entry points`)
    return
  }
  const broken = targets.filter((target) => !/^\.\/dist\/[^/]+\.(js|d\.ts)$/.test(target))
  if (broken.length > 0) fail(`${name} exports must point at ./dist build output, not: ${broken.join(', ')}`)
  for (const field of ['main', 'types']) {
    if (typeof manifest[field] !== 'string' || !manifest[field].startsWith('./dist/')) {
      fail(`${name} must set "${field}" to a ./dist path for older resolvers`)
    }
  }
}

function checkBuild(name, dir, manifest) {
  const build = manifest.scripts?.build
  if (typeof build !== 'string' || !build.includes('tsconfig.build.json')) {
    fail(`${name} needs a "build" script that compiles with tsconfig.build.json`)
  }
  const configPath = join(ROOT, dir, 'tsconfig.build.json')
  if (!existsSync(configPath)) {
    fail(`${name} has no tsconfig.build.json to emit dist/ output`)
    return
  }
  let config
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch {
    fail(`${name}/tsconfig.build.json is not valid JSON`)
    return
  }
  const options = config.compilerOptions ?? {}
  if (options.noEmit !== false) fail(`${name}/tsconfig.build.json must set "noEmit": false`)
  if (options.declaration !== true) fail(`${name}/tsconfig.build.json must set "declaration": true`)
  if (options.outDir !== 'dist') fail(`${name}/tsconfig.build.json must set "outDir": "dist"`)
}

function checkInternalDependencies(name, manifest, packages) {
  const deps = { ...(manifest.dependencies ?? {}), ...(manifest.peerDependencies ?? {}) }
  for (const [dependency, range] of Object.entries(deps)) {
    if (!dependency.startsWith('@hitly/')) continue
    if (!SDK_PACKAGES.includes(dependency)) {
      fail(`${name} depends on ${dependency}, which is not published to npm`)
      continue
    }
    if (typeof range !== 'string' || !/^\^\d+\.\d+\.\d+$/.test(range)) {
      fail(`${name} must depend on ${dependency} with a caret range, got ${JSON.stringify(range)}`)
      continue
    }
    const target = packages.get(dependency)
    if (target && !satisfies(range, target.manifest.version)) {
      fail(`${name} requires ${dependency}@${range} but the workspace is at ${target.manifest.version}`)
    }
  }
}

function checkPublishable(name, dir, manifest, packages) {
  if (manifest.private === true) fail(`${name} is published to npm but still marked "private": true`)
  if (manifest.publishConfig?.access !== 'public') fail(`${name} must set publishConfig.access to "public"`)
  if (!/^\d+\.\d+\.\d+$/.test(String(manifest.version))) fail(`${name} version ${JSON.stringify(manifest.version)} is not x.y.z`)
  if (typeof manifest.license !== 'string' || manifest.license.length === 0) fail(`${name} must declare a license`)
  // npm provenance attests which repository built the tarball; without a
  // repository field the attestation is useless to a consumer.
  const repositoryUrl = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url
  if (typeof repositoryUrl !== 'string' || !repositoryUrl.includes('github.com')) {
    fail(`${name} must declare a repository.url on GitHub for npm provenance`)
  }
  if (!Array.isArray(manifest.files) || !manifest.files.includes('dist')) {
    fail(`${name} must list "dist" in "files" so the build output ships`)
  }
  const readme = join(ROOT, dir, 'README.md')
  if (!existsSync(readme)) fail(`${name} needs a README.md — it is the npm package page`)
  else if (readFileSync(readme, 'utf8').trim().length < 200) fail(`${name}/README.md is too thin to publish`)
  checkExports(name, manifest)
  checkBuild(name, dir, manifest)
  checkInternalDependencies(name, manifest, packages)
}

function checkPrivate(name, manifest) {
  if (manifest.private !== true) fail(`${name} is not an npm product and must keep "private": true`)
}

/**
 * `changeset version` — what the release workflow runs to decide what to publish —
 * throws in two situations this guards against:
 *
 *   - a changeset mixes packages it releases with packages it skips (private or in
 *     the config `ignore` list). One mixed file blocks the whole release;
 *   - a changeset names a package that is not in the workspace at all.
 *
 * A workspace package that is neither publishable nor in `ignore` silently lands in
 * the "skipped" bucket, so it is reported here too: that is how a package added later
 * would start breaking releases.
 */
function checkChangesets(packages) {
  const dir = join(ROOT, '.changeset')
  const configPath = join(dir, 'config.json')
  // Changesets itself refuses to run without its folder, so there is nothing extra to
  // police when it is absent (the --root fixtures use this).
  if (!existsSync(configPath)) return
  let config
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch {
    fail('.changeset/config.json is not valid JSON')
    return
  }
  const ignored = new Set(Array.isArray(config.ignore) ? config.ignore : [])
  for (const name of packages.keys()) {
    if (!SDK_PACKAGES.includes(name) && !ignored.has(name)) {
      fail(`${name} is not published to npm, so it must be listed in .changeset/config.json "ignore"`)
    }
  }

  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.md') || file === 'README.md') continue
    const lines = readFileSync(join(dir, file), 'utf8').split(/\r?\n/)
    if (lines[0] !== '---') {
      fail(`.changeset/${file} has no frontmatter listing the packages it releases`)
      continue
    }
    const end = lines.indexOf('---', 1)
    if (end === -1) {
      fail(`.changeset/${file} has an unterminated frontmatter block`)
      continue
    }
    const listed = [...lines.slice(1, end).join('\n').matchAll(/^"([^"]+)":\s*(?:major|minor|patch)\s*$/gm)].map((match) => match[1])
    if (listed.length === 0) {
      fail(`.changeset/${file} releases no package — name at least one published package, or delete it`)
      continue
    }
    const unknown = listed.filter((name) => !packages.has(name))
    if (unknown.length > 0) {
      fail(`.changeset/${file} names ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not in the workspace`)
      continue
    }
    const released = listed.filter((name) => SDK_PACKAGES.includes(name))
    const skipped = listed.filter((name) => !SDK_PACKAGES.includes(name))
    if (released.length > 0 && skipped.length > 0) {
      fail(
        `.changeset/${file} mixes published packages (${released.join(', ')}) with packages changesets skips ` +
          `(${skipped.join(', ')}); drop the skipped ones or split the changeset`,
      )
    }
  }
}

console.log('sdk packages')
const packages = workspacePackages(ROOT, fail)

for (const name of SDK_PACKAGES) {
  const entry = packages.get(name)
  if (!entry) {
    fail(`${name} is listed as an npm package but no such workspace package exists`)
    continue
  }
  checkPublishable(name, entry.dir, entry.manifest, packages)
}
for (const [name, { manifest }] of packages) {
  if (!SDK_PACKAGES.includes(name)) checkPrivate(name, manifest)
}
checkChangesets(packages)

if (failures.length > 0) {
  console.error(`\n${failures.length} sdk package check(s) failed`)
  process.exit(1)
}
ok(`${SDK_PACKAGES.length} publishable packages, ${packages.size - SDK_PACKAGES.length} private workspace packages`)
console.log('all sdk package checks passed')
