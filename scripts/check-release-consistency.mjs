#!/usr/bin/env node
/**
 * Release consistency guard. Run from the repo root (or via `yarn check:release`):
 *
 *   node scripts/check-release-consistency.mjs
 *
 * Three checks, all offline:
 *
 * 1. **Version agreement.** Every surface that carries the product version must
 *    state the same semver: the root, app, web, mcp and mobile `package.json`s,
 *    the mobile `app.json` Expo version, and the MCP server's `SERVER_VERSION`.
 *    They drift otherwise, and a reviewer's "About" screen disagreeing with the
 *    tag is a support question we do not need.
 * 2. **Tag agreement.** When HEAD carries an annotated release tag `vX.Y.Z`, that
 *    tag must match the product version — the thing `git describe` prints after a
 *    release is what support asks you for. Changesets tags published SDK packages
 *    as `<name>@<version>`; those npm release tags at HEAD are expected and say
 *    nothing about the product version.
 * 3. **Status wording.** Current-status self-labels (`(alpha)`, `closed beta`,
 *    …) must not come back to the prose we publish: READMEs, docs, integrations,
 *    the llms.txt sources, and the agent skills. Dated archives (`docs/news/**`)
 *    keep what they said at the time, and legal copy is legal copy.
 * 4. **Public version claims.** The README status line and the releases docs page
 *    name the product version to readers, so they must say the same number as the
 *    code — a stale "Current release" is worse than none.
 *
 * The changelog must carry a section for the product version, so a version bump
 * without a release entry fails here rather than at release time.
 *
 * Exit code is non-zero with a list of failures. `--root <dir>` checks another
 * tree, which is what the negative tests in the web test suite use.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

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

const read = (path) => readFileSync(join(ROOT, path), 'utf8')

// ---------------------------------------------------------------- versions --

/** Every place the product version is declared. */
function productVersions() {
  const declared = []
  const pkgVersion = (path) => {
    try {
      declared.push({ where: path, version: JSON.parse(read(path)).version })
    } catch {
      fail(`${path} is missing or unreadable`)
    }
  }
  for (const path of [
    'package.json',
    'apps/app/package.json',
    'apps/web/package.json',
    'apps/mcp/package.json',
    'apps/mobile/package.json',
  ]) {
    pkgVersion(path)
  }
  try {
    declared.push({ where: 'apps/mobile/app.json (expo.version)', version: JSON.parse(read('apps/mobile/app.json')).expo?.version })
  } catch {
    fail('apps/mobile/app.json is missing or unreadable')
  }
  try {
    const server = read('apps/mcp/src/server.ts')
    const match = /const SERVER_VERSION = '([^']+)'/.exec(server)
    if (match) declared.push({ where: 'apps/mcp/src/server.ts (SERVER_VERSION)', version: match[1] })
    else fail('apps/mcp/src/server.ts no longer declares `const SERVER_VERSION = \'x.y.z\'`')
  } catch {
    fail('apps/mcp/src/server.ts is missing or unreadable')
  }
  return declared
}

function checkVersions() {
  const declared = productVersions()
  if (declared.length === 0) return null
  const seen = new Map()
  for (const { where, version } of declared) {
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
      fail(`${where} version ${JSON.stringify(version)} is not x.y.z`)
      continue
    }
    if (!seen.has(version)) seen.set(version, [])
    seen.get(version).push(where)
  }
  if (seen.size > 1) {
    for (const [version, where] of seen) fail(`version ${version} declared by: ${where.join(', ')}`)
    return null
  }
  const [version] = [...seen.keys()]
  ok(`product version ${version} across ${declared.length} surfaces`)
  return version
}

/**
 * Tags published SDK packages are tagged by Changesets as `<name>@<version>`
 * (`@hitly/core@0.1.0`). Those are npm release artifacts, not product releases,
 * so they may sit on HEAD next to — or instead of — a `vX.Y.Z` tag without
 * saying anything about the product version.
 */
const PRODUCT_TAG = /^v\d+\.\d+\.\d+$/
const PACKAGE_TAG = /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+@\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/

function tagsAtHead() {
  if (!existsSync(join(ROOT, '.git'))) return null
  try {
    return execFileSync('git', ['tag', '--points-at', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\n')
      .map((tag) => tag.trim())
      .filter(Boolean)
  } catch {
    return null
  }
}

function checkReleaseTag(tag, version) {
  // `docs/release.md` tags with `git tag -a`, so the release tag carries a
  // message and a tagger. A lightweight tag at HEAD is someone tagging locally.
  let tagType = ''
  try {
    tagType = execFileSync('git', ['cat-file', '-t', tag], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    fail(`tag ${tag} cannot be inspected with git cat-file`)
    return
  }
  if (tagType !== 'tag') fail(`tag ${tag} is lightweight; release tags are annotated (git tag -a)`)
  if (version === null) {
    fail(`tag ${tag} cannot be checked: product versions disagree or are missing`)
    return
  }
  if (tag !== `v${version}`) fail(`tag ${tag} does not match the product version v${version}`)
  else if (tagType === 'tag') ok(`tag ${tag} matches the product version`)
}

function checkTag(version) {
  const tags = tagsAtHead()
  if (tags === null) {
    ok('HEAD is not a release tag (tag check skipped)')
    return
  }
  const unexpected = tags.filter((tag) => !PRODUCT_TAG.test(tag) && !PACKAGE_TAG.test(tag))
  for (const tag of unexpected) fail(`tag ${tag} is not a product release tag (expected vX.Y.Z)`)
  const packageTags = tags.filter((tag) => PACKAGE_TAG.test(tag))
  if (packageTags.length > 0) ok(`ignoring ${packageTags.length} package release tag(s) at HEAD`)
  const releaseTags = tags.filter((tag) => PRODUCT_TAG.test(tag))
  if (releaseTags.length === 0) {
    ok('HEAD is not a release tag (tag check skipped)')
    return
  }
  if (releaseTags.length > 1) fail(`HEAD carries more than one release tag: ${releaseTags.join(', ')}`)
  for (const tag of releaseTags) checkReleaseTag(tag, version)
}

function checkChangelog(version) {
  if (version === null) return
  let body
  try {
    body = read('CHANGELOG.md')
  } catch {
    fail('CHANGELOG.md is missing')
    return
  }
  const heading = new RegExp(`^## v?${version.replace(/\./g, '\\.')}\\b`, 'm')
  if (!heading.test(body)) fail(`CHANGELOG.md has no section for v${version}`)
  else ok(`CHANGELOG.md documents v${version}`)
}

/**
 * The two places that tell a reader which version is current. Both are prose, so
 * nothing else ties them to the code and they are exactly what goes stale after
 * a bump.
 */
function checkPublicVersionClaims(version) {
  if (version === null) return
  const pins = [
    { where: 'README.md', text: `v${version}`, why: 'the status line must name the current version' },
    {
      where: 'apps/web/content/docs/releases.mdx',
      text: `releases/tag/v${version}`,
      why: 'the releases page must link the current tag',
    },
  ]
  for (const { where, text, why } of pins) {
    let body
    try {
      body = read(where)
    } catch {
      fail(`${where} is missing or unreadable`)
      continue
    }
    if (!body.includes(text)) fail(`${where} does not mention ${text} — ${why}`)
    else ok(`${where} names ${text}`)
  }
}

// ------------------------------------------------------------ status words --

/** Current-status self-labels. A product is either released or it is not. */
const BANNED = [/\balphan?\b/i, /\bbeta\b/i]

/** Uses of those words that are not a status claim about HITLy. */
const ALLOWED = [
  /alpha[- ]?(free|channel|bounds|blend|opacity|matte)/i,
  /no alpha/i,
  /\balready\b/i,
  /['"]beta['"]/i, // option labels in examples
  /\balpha[-_]?(order|sort|string)/i,
]

/** Published prose, minus dated archives and legal copy. */
const SCAN_ROOTS = ['docs', 'apps/web/content', 'apps', 'packages', 'examples', '.cursor']
const SCAN_FILES = ['README.md', 'AGENT.md', 'CHANGELOG.md', 'apps/web/lib/llms.ts']
const SKIP_DIRS = new Set(['node_modules', '.next', 'dist', 'build', 'coverage'])
// docs/news are dated editions kept as published; legal copy disclaims
// preview features generically rather than labelling the product.
const EXEMPT = [/^docs\/news\//, /^apps\/web\/content\/legal\//]
const EXTENSIONS = new Set(['.md', '.mdx'])

function* walk(dir) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) continue
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) yield* walk(path)
    else if (EXTENSIONS.has(path.slice(path.lastIndexOf('.')))) yield path
  }
}

function scanFile(path) {
  const rel = relative(ROOT, path).split(sep).join('/')
  if (EXEMPT.some((pattern) => pattern.test(rel))) return
  const lines = readFileSync(path, 'utf8').split('\n')
  lines.forEach((line, index) => {
    if (!BANNED.some((pattern) => pattern.test(line))) return
    const stripped = ALLOWED.reduce((text, pattern) => text.replace(pattern, ''), line)
    if (!BANNED.some((pattern) => pattern.test(stripped))) return
    fail(`${rel}:${index + 1} still labels the product: ${stripped.trim().slice(0, 120)}`)
  })
}

function checkWording() {
  const files = new Set()
  for (const root of SCAN_ROOTS) {
    if (!existsSync(join(ROOT, root))) continue
    if (statSync(join(ROOT, root)).isFile()) files.add(join(ROOT, root))
    else for (const file of walk(join(ROOT, root))) files.add(file)
  }
  for (const file of SCAN_FILES) {
    if (existsSync(join(ROOT, file))) files.add(join(ROOT, file))
  }
  for (const file of files) scanFile(file)
  if (failures.length === 0) ok(`no alpha/beta status labels in ${files.size} published files`)
}

console.log('release consistency')
const version = checkVersions()
checkTag(version)
checkChangelog(version)
checkPublicVersionClaims(version)
checkWording()

if (failures.length > 0) {
  console.error(`\n${failures.length} release consistency check(s) failed`)
  process.exit(1)
}
console.log('all release consistency checks passed')
