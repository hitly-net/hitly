#!/usr/bin/env node
/**
 * Install-and-use smoke test for the published SDK packages. Run from the repo root:
 *
 *   yarn build:sdk && node scripts/smoke-sdk-packages.mjs
 *
 * `yarn test` exercises the packages as workspace TypeScript source, which is not what
 * an npm consumer gets. This checks the artifact instead: `npm pack` every published
 * package, install the tarballs into a scratch package with a plain `npm install`, then
 * typecheck and import every entry point the way a customer would. It catches what only
 * shows up after publish — missing dist files, `exports` Node cannot resolve, broken
 * declaration files, internal dependency ranges that cannot be installed.
 *
 * Nothing under `@hitly/*` is fetched from the registry: the `@hitly/core` tarball
 * satisfies the caret ranges the plugins declare, so what installs here is what we ship.
 *
 * Pass `--keep` to leave the scratch tree behind for inspection. Exit code is non-zero
 * on any failure.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SDK_PACKAGES, workspacePackages } from './sdk-packages.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const KEEP = process.argv.includes('--keep')

const failures = []
const step = (message) => console.log(`  …    ${message}`)
const ok = (message) => console.log(`  ok   ${message}`)
const fail = (message) => {
  failures.push(message)
  console.log(`  FAIL ${message}`)
}

function run(command, args, cwd, label) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' })
  if (result.error) {
    fail(`${label} could not run: ${result.error.message}`)
    return null
  }
  if (result.status !== 0) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
    const tail = output ? `\n${output.split('\n').slice(-20).join('\n')}` : ''
    fail(`${label} exited ${result.status}${tail}`)
    return null
  }
  return result.stdout ?? ''
}

/**
 * Runtime values each package must expose, plus the subpaths that must resolve. Types
 * are checked in the generated `smoke.ts` instead, since they vanish at runtime.
 */
const EXPECTED_EXPORTS = {
  '@hitly/core': ['PLUGIN_IDS', 'allowedActionsFor', 'canonicalJson', 'canFromMap'],
  '@hitly/plugin-http': ['httpPlugin', 'signBody', 'verifyHttpSignature'],
  '@hitly/plugin-mastra': ['mastraPlugin', 'ingestMastra', 'signHitlyResume', 'verifyHitlyResume'],
  '@hitly/plugin-langgraph': ['langgraphPlugin', 'signHitlyResume', 'verifyHitlyResume'],
  '@hitly/plugin-temporal': ['temporalPlugin', 'HITLY_TEMPORAL_SIGNAL'],
  '@hitly/plugin-hermes': ['hermesPlugin', 'ingestHermes'],
}

const EXTRA_SUBPATHS = {
  '@hitly/core': ['./address-classify', './destination-check'],
  '@hitly/plugin-http': ['./sign', './deliver', './callback-auth'],
}

/** Types a consumer should be able to import by name. */
const EXPECTED_TYPES = {
  '@hitly/core': ['ApprovalEnvelope', 'HitlyPlugin', 'DecisionPayload'],
  '@hitly/plugin-http': ['HttpDecisionPayload'],
  '@hitly/plugin-mastra': ['MastraIngestPayload'],
  '@hitly/plugin-langgraph': [],
  '@hitly/plugin-temporal': ['TemporalResumeHandle'],
  '@hitly/plugin-hermes': ['HermesIngestPayload'],
}

const packages = workspacePackages(ROOT, fail)
const published = []
for (const name of SDK_PACKAGES) {
  const entry = packages.get(name)
  if (!entry) {
    fail(`${name} is listed as an npm package but is not a workspace package`)
    continue
  }
  const entryFile = entry.manifest.exports?.['.']?.default ?? entry.manifest.exports?.['.']
  if (typeof entryFile !== 'string' || !existsSync(join(ROOT, entry.dir, entryFile))) {
    fail(`${name} is missing ${entryFile ?? 'its entry point'} — run \`yarn build:sdk\` first`)
    continue
  }
  published.push({ name, dir: join(ROOT, entry.dir), manifest: entry.manifest })
}
if (failures.length > 0) {
  console.error(`\n${failures.length} sdk smoke check(s) failed`)
  process.exit(1)
}

const scratch = mkdtempSync(join(tmpdir(), 'hitly-sdk-smoke-'))
const tarballDir = join(scratch, 'tarballs')
const consumer = join(scratch, 'consumer')
mkdirSync(tarballDir, { recursive: true })
mkdirSync(consumer, { recursive: true })
console.log('sdk package smoke test')
console.log(`scratch: ${scratch}`)

/** Pack, install, typecheck, import — then bail out with the failure list. */
function finish() {
  if (failures.length > 0) {
    console.error(`\n${failures.length} sdk smoke check(s) failed`)
    if (KEEP) console.error(`scratch tree kept at ${scratch}`)
    process.exit(1)
  }
  if (KEEP) console.log(`scratch tree kept at ${scratch}`)
  else rmSync(scratch, { recursive: true, force: true })
  console.log('all sdk smoke checks passed')
}

// 1. Pack every package exactly as npm would publish it, honouring "files".
step('npm pack')
const tarballs = {}
for (const { name, dir } of published) {
  const output = run('npm', ['pack', '--pack-destination', tarballDir, '--json'], dir, `npm pack ${name}`)
  if (output === null) continue
  try {
    const [info] = JSON.parse(output)
    tarballs[name] = join(tarballDir, info.filename)
  } catch {
    fail(`npm pack ${name} returned unparseable JSON: ${output.slice(0, 200)}`)
  }
}
if (Object.keys(tarballs).length !== published.length) finish()
ok(`${published.length} tarball(s) packed`)

// 2. Install the tarballs into a scratch consumer with a plain npm install.
//    Optional peers (the @mastra/core types peer) are left out: nothing we ship
//    imports them at runtime, and pulling the whole Mastra package would make this
//    gate about somebody else's dependency tree.
step('npm install')
writeFileSync(
  join(consumer, 'package.json'),
  `${JSON.stringify(
    {
      name: 'hitly-sdk-smoke-consumer',
      version: '0.0.0',
      private: true,
      type: 'module',
      dependencies: Object.fromEntries(
        Object.entries(tarballs).map(([name, tarball]) => [name, `file:${tarball}`]),
      ),
    },
    null,
    2,
  )}\n`,
)
if (run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--omit=optional'], consumer, 'npm install') === null) {
  finish()
}
ok('tarballs install into a fresh consumer')

// 3. Import every entry point at runtime, the way Node will for a customer.
step('node import')
const runtimeLines = []
for (const name of SDK_PACKAGES) {
  for (const subpath of ['.', ...(EXTRA_SUBPATHS[name] ?? [])]) {
    const specifier = subpath === '.' ? name : `${name}/${subpath.replace(/^\.\//, '')}`
    runtimeLines.push(`{`)
    runtimeLines.push(`  const mod = await import(${JSON.stringify(specifier)})`)
    runtimeLines.push(`  assert.ok(Object.keys(mod).length > 0, ${JSON.stringify(`${specifier} exports nothing`)})`)
    for (const exported of EXPECTED_EXPORTS[name] ?? []) {
      if (subpath !== '.') continue
      runtimeLines.push(`  assert.ok(${JSON.stringify(exported)} in mod, ${JSON.stringify(`${name} must export ${exported}`)})`)
    }
    runtimeLines.push(`  checked.push(${JSON.stringify(specifier)})`)
    runtimeLines.push(`}`)
  }
}
writeFileSync(
  join(consumer, 'smoke.mjs'),
  `import assert from 'node:assert/strict'\nconst checked = []\n${runtimeLines.join('\n')}\nconsole.log(\`imported \${checked.length} entry point(s)\`)\n`,
)
if (run('node', ['smoke.mjs'], consumer, 'node smoke.mjs') === null) finish()
ok('every entry point imports under Node ESM')

// 4. Typecheck the shipped declarations. skipLibCheck mirrors what most consumers run
//    with; a missing or misnamed export is still reported against this file.
step('tsc')
const typeLines = []
for (const name of SDK_PACKAGES) {
  const values = (EXPECTED_EXPORTS[name] ?? []).slice(0, 2)
  const types = EXPECTED_TYPES[name] ?? []
  if (values.length > 0) typeLines.push(`import { ${values.join(', ')} } from ${JSON.stringify(name)}`)
  if (types.length > 0) typeLines.push(`import type { ${types.join(', ')} } from ${JSON.stringify(name)}`)
  typeLines.push(`void [${values.join(', ')}]`)
}
writeFileSync(join(consumer, 'smoke.ts'), `${typeLines.join('\n')}\n`)
writeFileSync(
  join(consumer, 'tsconfig.json'),
  `${JSON.stringify(
    {
      compilerOptions: {
        target: 'ES2022',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
      },
      include: ['smoke.ts'],
    },
    null,
    2,
  )}\n`,
)
const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
if (!existsSync(tsc)) fail(`no typescript install at ${tsc} — run \`yarn install\` first`)
else if (run(process.execPath, [tsc, '-p', 'tsconfig.json'], consumer, 'tsc') === null) finish()
ok('shipped declarations typecheck from a consumer')

finish()
