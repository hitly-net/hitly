import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The release facts (one product version across every surface, a changelog
// section for it, no stale status labels in what we publish) are checked by
// scripts/check-release-consistency.mjs. Running it here means CI checks them
// wherever the suite runs, instead of depending on a step that can drift from
// the script. `yarn check:release` runs the same script by hand before tagging.
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const guardScript = join(repoRoot, 'scripts', 'check-release-consistency.mjs')

test('the release consistency guard passes', () => {
  const result = spawnSync(process.execPath, ['scripts/check-release-consistency.mjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, `release guard failed:\n${result.stdout}${result.stderr}`)
  assert.match(result.stdout, /all release consistency checks passed/)
})

// --- the guard itself, on a throwaway tree ---------------------------------
// A guard nobody has seen fail is a rumour. Each case below builds a minimal
// tree that passes, breaks exactly one release fact, and requires a non-zero
// exit plus the message naming that fact.

const VERSION = '0.9.0'

/** A tree carrying every surface the guard reads, all agreeing. */
function makeTree(
  options: { version?: string; tag?: string; annotated?: boolean; extraTags?: string[] } = {},
): string {
  const version = options.version ?? VERSION
  const root = mkdtempSync(join(tmpdir(), 'hitly-release-tree-'))
  const write = (path: string, text: string) => {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, text)
  }
  const pkg = (path: string, v: string) => write(path, JSON.stringify({ name: path, version: v }))
  pkg('package.json', version)
  pkg('apps/app/package.json', version)
  pkg('apps/web/package.json', version)
  pkg('apps/mcp/package.json', version)
  pkg('apps/mobile/package.json', version)
  write('apps/mobile/app.json', JSON.stringify({ expo: { version } }))
  write('apps/mcp/src/server.ts', `const SERVER_VERSION = '${version}'\n`)
  write('CHANGELOG.md', `# Changelog\n\n## v${version} — today\n\n- The release.\n`)
  write('README.md', `# HITLy\n\n**v${version}** — Cloud is open for sign-up.\n`)
  write(
    'apps/web/content/docs/releases.mdx',
    `Current release: **v${version}** — [notes](https://github.com/hitly-net/hitly/releases/tag/v${version}).\n`,
  )
  const releaseTags = [options.tag, ...(options.extraTags ?? [])].filter((tag): tag is string => Boolean(tag))
  if (releaseTags.length > 0) {
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@example.com',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@example.com',
        },
      })
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
    }
    git('init', '-q')
    git('add', '-A')
    git('commit', '-q', '-m', 'release')
    for (const tag of releaseTags) {
      // Changesets tags published packages without a message; only the product
      // release tag is annotated (see `docs/release.md`).
      if (options.annotated === false || tag !== options.tag) git('tag', tag)
      else git('tag', '-a', '-m', `HITLy ${tag}`, tag)
    }
  }
  return root
}

function runGuard(root: string) {
  return spawnSync(process.execPath, [guardScript, '--root', root], { encoding: 'utf8' })
}

/** Assert the guard rejects this tree, and say which fact it named. */
function expectFailure(root: string, pattern: RegExp) {
  const result = runGuard(root)
  assert.notEqual(result.status, 0, `expected the guard to fail the tree\n${result.stdout}`)
  assert.match(result.stdout, pattern)
  return result
}

test('the guard accepts a tree whose release facts agree', () => {
  const root = makeTree()
  try {
    const result = runGuard(root)
    assert.equal(result.status, 0, result.stdout)
    assert.match(result.stdout, /all release consistency checks passed/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a version that drifted on one surface', () => {
  const root = makeTree()
  try {
    writeFileSync(join(root, 'apps/web/package.json'), JSON.stringify({ name: '@hitly/web', version: '0.9.1' }))
    expectFailure(root, /version 0\.9\.1 declared by: apps\/web\/package\.json/)
    expectFailure(root, /version 0\.9\.0 declared by: package\.json/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a version that is not x.y.z', () => {
  const root = makeTree()
  try {
    writeFileSync(join(root, 'apps/mobile/app.json'), JSON.stringify({ expo: { version: '0.9' } }))
    expectFailure(root, /apps\/mobile\/app\.json \(expo\.version\) version "0\.9" is not x\.y\.z/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a missing or unreadable version surface', () => {
  const root = makeTree()
  try {
    rmSync(join(root, 'apps/mcp/src/server.ts'))
    expectFailure(root, /apps\/mcp\/src\/server\.ts is missing or unreadable/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a changelog without a section for the product version', () => {
  const root = makeTree()
  try {
    writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## v0.8.0 — last year\n\n- Older.\n')
    expectFailure(root, /CHANGELOG\.md has no section for v0\.9\.0/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a missing changelog', () => {
  const root = makeTree()
  try {
    rmSync(join(root, 'CHANGELOG.md'))
    expectFailure(root, /CHANGELOG\.md is missing/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a tag that disagrees with the code', () => {
  const root = makeTree({ tag: 'v1.2.3' })
  try {
    expectFailure(root, /tag v1\.2\.3 does not match the product version v0\.9\.0/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a lightweight release tag', () => {
  const root = makeTree({ tag: `v${VERSION}`, annotated: false })
  try {
    expectFailure(root, /tag v0\.9\.0 is lightweight; release tags are annotated/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a tag that is not a release tag', () => {
  const root = makeTree({ tag: '0.9.0-rc1' })
  try {
    expectFailure(root, /tag 0\.9\.0-rc1 is not a product release tag/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard accepts a matching annotated release tag', () => {
  const root = makeTree({ tag: `v${VERSION}` })
  try {
    const result = runGuard(root)
    assert.equal(result.status, 0, result.stdout)
    assert.match(result.stdout, /tag v0\.9\.0 matches the product version/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// `changeset publish` tags each published package at HEAD. Those tags land on the
// product release commit, so the guard must read them as npm release artifacts
// rather than as a product version claim.
test('the guard ignores package release tags alongside the product tag', () => {
  const root = makeTree({ tag: `v${VERSION}`, extraTags: ['@hitly/core@0.1.0', '@hitly/plugin-http@0.2.0'] })
  try {
    const result = runGuard(root)
    assert.equal(result.status, 0, result.stdout)
    assert.match(result.stdout, /tag v0\.9\.0 matches the product version/)
    assert.match(result.stdout, /ignoring 2 package release tag\(s\) at HEAD/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard skips the product tag check when HEAD only has package tags', () => {
  const root = makeTree({ extraTags: ['@hitly/core@0.1.0'] })
  try {
    const result = runGuard(root)
    assert.equal(result.status, 0, result.stdout)
    assert.match(result.stdout, /ignoring 1 package release tag\(s\) at HEAD/)
    assert.match(result.stdout, /HEAD is not a release tag \(tag check skipped\)/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects current-status labels in published prose', () => {
  const root = makeTree()
  try {
    writeFileSync(
      join(root, 'apps/web/content/docs/releases.mdx'),
      'Current release: **v0.9.0** — [notes](https://github.com/hitly-net/hitly/releases/tag/v0.9.0).\n' +
        'HITLy is currently in closed beta.\n',
    )
    expectFailure(root, /still labels the product: HITLy is currently in closed beta\./)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a README whose status line names another version', () => {
  const root = makeTree()
  try {
    writeFileSync(join(root, 'README.md'), '# HITLy\n\n**v0.8.0** — Cloud is open for sign-up.\n')
    expectFailure(root, /README\.md does not mention v0\.9\.0/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the guard rejects a releases page linking another tag', () => {
  const root = makeTree()
  try {
    writeFileSync(
      join(root, 'apps/web/content/docs/releases.mdx'),
      'Current release: **v0.9.0** — [notes](https://github.com/hitly-net/hitly/releases).\n',
    )
    expectFailure(root, /releases\.mdx does not mention releases\/tag\/v0\.9\.0/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
