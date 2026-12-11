import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const GUARD = join(import.meta.dirname, 'check-sdk-packages.mjs')

function run(root) {
  return spawnSync(process.execPath, [GUARD, '--root', root], { encoding: 'utf8' })
}

function expectFailure(root, pattern) {
  const result = run(root)
  assert.notEqual(result.status, 0, `expected failure, got:\n${result.stdout}`)
  assert.match(result.stdout + result.stderr, pattern)
}

const README = '# HITLy SDK package\n\nHuman-in-the-loop approval tooling for HITLy.\n'.repeat(4)

/** A publishable manifest, in the shape the guard accepts. */
function sdkManifest(name, options = {}) {
  return {
    name,
    version: '0.1.0',
    license: 'Apache-2.0',
    type: 'module',
    repository: { type: 'git', url: 'git+https://github.com/hitly-net/hitly.git' },
    publishConfig: { access: 'public' },
    files: ['dist', 'README.md'],
    main: './dist/index.js',
    types: './dist/index.d.ts',
    exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } },
    scripts: { build: 'tsc -p tsconfig.build.json' },
    ...options,
  }
}

const BUILD_CONFIG = { compilerOptions: { noEmit: false, declaration: true, outDir: 'dist' } }

/**
 * A workspace the guard accepts: two published packages, one app, one example.
 * `write` runs after the defaults so a test can break exactly one rule.
 */
const PUBLISHED_DIRS = {
  'packages/core': '@hitly/core',
  'packages/plugin-mastra': '@hitly/plugin-mastra',
  'packages/plugin-langgraph': '@hitly/plugin-langgraph',
  'packages/plugin-temporal': '@hitly/plugin-temporal',
  'packages/plugin-http': '@hitly/plugin-http',
  'packages/plugin-hermes': '@hitly/plugin-hermes',
}

function makeTree(write = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'sdk-packages-'))
  const pack = (dir, manifest, { buildConfig = BUILD_CONFIG, readme = README } = {}) => {
    const packageDir = join(root, dir)
    mkdirSync(packageDir, { recursive: true })
    writeFileSync(join(packageDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    if (buildConfig) writeFileSync(join(packageDir, 'tsconfig.build.json'), `${JSON.stringify(buildConfig, null, 2)}\n`)
    if (readme) writeFileSync(join(packageDir, 'README.md'), readme)
  }
  for (const [dir, name] of Object.entries(PUBLISHED_DIRS)) {
    pack(
      dir,
      name === '@hitly/core'
        ? sdkManifest(name)
        : { ...sdkManifest(name), dependencies: { '@hitly/core': '^0.1.0' } },
    )
  }
  pack('packages/mail', { name: '@hitly/mail', version: '0.1.0', private: true }, { buildConfig: null, readme: null })
  pack('apps/app', { name: '@hitly/app', version: '0.9.0', private: true }, { buildConfig: null, readme: null })
  pack('examples/demo', { name: '@hitly/example-demo', version: '0.1.0', private: true }, { buildConfig: null, readme: null })
  write(root)
  return root
}

const trees = []
const tree = (write) => {
  const root = makeTree(write)
  trees.push(root)
  return root
}
test.after(() => {
  for (const root of trees) rmSync(root, { recursive: true, force: true })
})

function editManifest(root, dir, change) {
  const path = join(root, dir, 'package.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, `${JSON.stringify(change(manifest), null, 2)}\n`)
}

test('the shipped workspace passes the guard', () => {
  const result = spawnSync(process.execPath, [GUARD], {
    cwd: join(import.meta.dirname, '..'),
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /all sdk package checks passed/)
})

test('a conforming workspace passes', () => {
  const result = run(tree())
  assert.equal(result.status, 0, result.stdout)
  assert.match(result.stdout, /all sdk package checks passed/)
})

test('a published package may not stay private', () => {
  expectFailure(
    tree((root) => editManifest(root, 'packages/core', (m) => ({ ...m, private: true }))),
    /@hitly\/core is published to npm but still marked "private": true/,
  )
})

test('exports must point at build output, not source', () => {
  expectFailure(
    tree((root) =>
      editManifest(root, 'packages/core', (m) => ({
        ...m,
        exports: { '.': { types: './src/index.ts', default: './src/index.ts' } },
      })),
    ),
    /@hitly\/core exports must point at \.\/dist build output, not: \.\/src\/index\.ts/,
  )
})

test('a published package must ship its dist directory', () => {
  expectFailure(
    tree((root) => editManifest(root, 'packages/core', (m) => ({ ...m, files: ['README.md'] }))),
    /@hitly\/core must list "dist" in "files"/,
  )
})

test('workspace dependencies need a caret range, not a wildcard', () => {
  expectFailure(
    tree((root) =>
      editManifest(root, 'packages/plugin-http', (m) => ({ ...m, dependencies: { '@hitly/core': '*' } })),
    ),
    /@hitly\/plugin-http must depend on @hitly\/core with a caret range, got "\*"/,
  )
})

test('a workspace dependency range must match the workspace version', () => {
  expectFailure(
    tree((root) =>
      editManifest(root, 'packages/plugin-http', (m) => ({ ...m, dependencies: { '@hitly/core': '^0.9.0' } })),
    ),
    /@hitly\/plugin-http requires @hitly\/core@\^0\.9\.0 but the workspace is at 0\.1\.0/,
  )
})

test('a published package may not depend on a private workspace package', () => {
  expectFailure(
    tree((root) =>
      editManifest(root, 'packages/plugin-http', (m) => ({ ...m, dependencies: { '@hitly/mail': '^0.1.0' } })),
    ),
    /@hitly\/plugin-http depends on @hitly\/mail, which is not published to npm/,
  )
})

test('everything outside the published set stays private', () => {
  expectFailure(
    tree((root) =>
      editManifest(root, 'packages/mail', (m) => {
        const { private: _private, ...rest } = m
        return rest
      }),
    ),
    /@hitly\/mail is not an npm product and must keep "private": true/,
  )
})

test('a published package needs a README worth reading', () => {
  expectFailure(
    tree((root) => writeFileSync(join(root, 'packages/core/README.md'), '# @hitly/core\n')),
    /@hitly\/core\/README\.md is too thin to publish/,
  )
})

test('a published package needs a build that emits declarations', () => {
  expectFailure(
    tree((root) =>
      writeFileSync(
        join(root, 'packages/core/tsconfig.build.json'),
        JSON.stringify({ compilerOptions: { declaration: true, outDir: 'dist' } }),
      ),
    ),
    /@hitly\/core\/tsconfig\.build\.json must set "noEmit": false/,
  )
})

test('npm provenance needs a repository url', () => {
  expectFailure(
    tree((root) => editManifest(root, 'packages/core', (m) => ({ ...m, repository: undefined }))),
    /@hitly\/core must declare a repository\.url on GitHub for npm provenance/,
  )
})

const PRIVATE_PACKAGES = ['@hitly/app', '@hitly/example-demo', '@hitly/mail']

function writeChangesetSetup(root, { ignore = PRIVATE_PACKAGES, changesets = {} } = {}) {
  mkdirSync(join(root, '.changeset'), { recursive: true })
  writeFileSync(join(root, '.changeset/config.json'), `${JSON.stringify({ ignore }, null, 2)}\n`)
  for (const [file, entries] of Object.entries(changesets)) {
    const frontmatter = Object.entries(entries)
      .map(([name, type]) => `"${name}": ${type}`)
      .join('\n')
    writeFileSync(join(root, '.changeset', file), `---\n${frontmatter}\n---\n\nWhat changed.\n`)
  }
}

test('changesets that only name private packages are left alone', () => {
  const result = run(
    tree((root) => writeChangesetSetup(root, { changesets: { 'app-only.md': { '@hitly/app': 'patch' } } })),
  )
  assert.equal(result.status, 0, result.stdout)
})

test('a changeset may not mix published packages with skipped ones', () => {
  expectFailure(
    tree((root) =>
      writeChangesetSetup(root, {
        changesets: { 'mixed.md': { '@hitly/core': 'minor', '@hitly/app': 'patch' } },
      }),
    ),
    /mixed\.md mixes published packages \(@hitly\/core\) with packages changesets skips \(@hitly\/app\)/,
  )
})

test('every private workspace package belongs in the changeset ignore list', () => {
  expectFailure(
    tree((root) => writeChangesetSetup(root, { ignore: ['@hitly/app', '@hitly/example-demo'] })),
    /@hitly\/mail is not published to npm, so it must be listed in \.changeset\/config\.json "ignore"/,
  )
})

test('a changeset naming a package outside the workspace fails', () => {
  expectFailure(
    tree((root) =>
      writeChangesetSetup(root, { changesets: { 'renamed.md': { '@hitly/plugin-old-name': 'patch' } } }),
    ),
    /renamed\.md names @hitly\/plugin-old-name, which is not in the workspace/,
  )
})

test('a changeset without a release entry fails', () => {
  expectFailure(
    tree((root) => {
      writeChangesetSetup(root)
      writeFileSync(join(root, '.changeset/hollow.md'), '---\n---\n\nNothing named.\n')
    }),
    /hollow\.md releases no package/,
  )
})
