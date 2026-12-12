import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Shared description of the `@hitly/*` packages we publish to npm.
 *
 * Adding a package here is a product decision: it also has to be versioned by
 * Changesets and listed in `.cursor/skills/hitly-release/packages.md`. Everything
 * else in the workspace stays `"private": true`.
 */
export const SDK_PACKAGES = [
  '@hitly/core',
  '@hitly/plugin-mastra',
  '@hitly/plugin-langgraph',
  '@hitly/plugin-temporal',
  '@hitly/plugin-http',
  '@hitly/plugin-hermes',
]

/** Workspace globs from the root `package.json`, as concrete directories. */
export const WORKSPACE_DIRS = ['packages', 'apps', 'examples']

/**
 * Every workspace package manifest, keyed by package name.
 *
 * @param {string} root repository root to scan
 * @param {(message: string) => void} [onProblem] called for a directory that
 *   holds an unreadable or nameless manifest, so callers can report it as a failure
 * @returns {Map<string, { dir: string, manifest: any }>}
 */
export function workspacePackages(root, onProblem = () => {}) {
  const found = new Map()
  for (const dir of WORKSPACE_DIRS) {
    let entries
    try {
      entries = readdirSync(join(root, dir))
    } catch {
      continue
    }
    for (const entry of entries) {
      const manifestPath = join(root, dir, entry, 'package.json')
      if (!existsSync(manifestPath)) continue
      let manifest
      try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      } catch {
        onProblem(`${dir}/${entry}/package.json is not valid JSON`)
        continue
      }
      if (!manifest.name) {
        onProblem(`${dir}/${entry}/package.json has no name`)
        continue
      }
      found.set(manifest.name, { dir: `${dir}/${entry}`, manifest })
    }
  }
  return found
}
