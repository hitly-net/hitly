import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

/**
 * The mobile app and the web app are separate deployables sharing one URL space,
 * and nothing linked them: when `/api/v1/workspaces` was documented and called
 * from the client but never implemented (issue #250), the picker simply vanished
 * and the inbox looked empty. This test closes that gap — every path the mobile
 * client calls must exist as a route handler in apps/app exporting that method.
 */

const here = dirname(fileURLToPath(import.meta.url))
const clientSource = readFileSync(join(here, 'api/hitly-client.ts'), 'utf8')
const appApiRoot = join(here, '..', '..', '..', 'apps', 'app', 'app', 'api')

type ClientCall = { method: string; path: string[] }

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/**
 * Pull `request(...)` and `fetch(...)` call paths out of the client source.
 * Paths arrive as template literals with the base URL and ids interpolated; the
 * query-suffix form (`/api/v1/inbox${suffix}`) keeps its literal prefix.
 */
export function clientCalls(source: string): ClientCall[] {
  const calls: ClientCall[] = []
  const pattern = /(?:request(?:<[^>]*>)?|fetch)\(((?:[^()]|\([^()]*\))*)\)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source))) {
    const args = match[1]
    const literal = /^\s*(`[^`]*`|'[^']*')/.exec(args)?.[1]
    if (!literal) continue
    const path = normalizeCallPath(literal.slice(1, -1))
    if (path.length === 0) continue
    const method = /method:\s*'(GET|POST|PUT|PATCH|DELETE)'/.exec(args)?.[1] ?? 'GET'
    calls.push({ method, path })
  }
  return calls
}

export function normalizeCallPath(literal: string): string[] {
  const withoutBase = literal.replace(/^\$\{[^}]*\}/, '') // the interpolated base URL
  // The generic `request()` helper itself calls fetch(`${baseUrl}${path}`) — a
  // variable, not a route, and not ours to check.
  if (!withoutBase.startsWith('/')) return []
  return withoutBase
    .split('?')[0]
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      if (!segment.includes('${')) return segment
      const literalPart = segment.replace(/\$\{[^}]*\}/g, '')
      // `/api/v1/approvals/${id}` is a dynamic segment, `/api/v1/inbox${suffix}`
      // is a path with a query string glued on.
      return literalPart === '' ? ':param' : literalPart
    })
    .filter((segment, index) => segment !== 'api' || index > 0) // tree is rooted at app/api
}

/** The apps/app route tree: `v1/approvals/:id/decide` -> exported HTTP methods. */
export function routeTree(root: string): Map<string, string[]> {
  const routes = new Map<string, string[]>()
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) {
        walk(full)
        continue
      }
      if (entry !== 'route.ts' && entry !== 'route.tsx') continue
      const source = readFileSync(full, 'utf8')
      const methods = METHODS.filter((method) =>
        new RegExp(`^export\\s+(?:async\\s+)?function\\s+${method}\\b|^export\\s+const\\s+${method}\\b`, 'm').test(source),
      )
      const segments = relative(root, dirname(full))
        .split(sep)
        .filter(Boolean)
        .map((segment) => (segment.startsWith('[...') ? '**' : segment.startsWith('[') ? ':param' : segment))
      routes.set(segments.join('/'), methods)
    }
  }
  walk(root)
  return routes
}

function matchesRoute(route: string[], segments: string[]): boolean {
  if (route[route.length - 1] === '**') {
    const head = route.slice(0, -1)
    return head.length <= segments.length && head.every((part, i) => part === ':param' || part === segments[i])
  }
  return route.length === segments.length && route.every((part, i) => part === ':param' || part === segments[i])
}

/** The methods exported for a call path, or null when no route serves it. */
export function routeMethodsFor(routes: Map<string, string[]>, segments: string[]): string[] | null {
  for (const [route, methods] of routes) {
    if (matchesRoute(route.split('/'), segments)) return methods
  }
  return null
}

const routes = routeTree(appApiRoot)
const describe = (call: ClientCall) => `${call.method} /api/${call.path.join('/')}`

test('the mobile client only calls paths that exist as routes in apps/app', () => {
  assert.ok(routes.size > 20, `expected to discover the apps/app route tree, found ${routes.size} routes`)
  const calls = clientCalls(clientSource)
  assert.ok(calls.length >= 15, `expected the client to declare its calls, found ${calls.length}`)
  const missing = calls.filter((call) => routeMethodsFor(routes, call.path) === null).map(describe)
  assert.deepEqual(missing, [], 'hitly-client.ts calls paths with no route handler in apps/app/app/api')
})

test('apps/app exports a handler for the method each mobile call uses', () => {
  const wrongMethod = clientCalls(clientSource)
    .map((call) => ({ call, methods: routeMethodsFor(routes, call.path) }))
    .filter((entry) => entry.methods !== null && !entry.methods.includes(entry.call.method))
    .map((entry) => `${describe(entry.call)} (route exports: ${entry.methods!.join(', ') || 'nothing'})`)
  assert.deepEqual(wrongMethod, [], 'route handlers must export the method the mobile client uses')
})

test('the workspace picker endpoints exist, so the picker cannot silently vanish again', () => {
  const endpoints: Array<[string, string[]]> = [
    ['GET', ['api', 'v1', 'workspaces']],
    ['POST', ['api', 'v1', 'workspaces', 'current']],
  ]
  for (const [method, segments] of endpoints) {
    const path = segments.slice(1) // the tree is rooted at app/api
    const methods = routeMethodsFor(routes, path)
    assert.ok(methods, `/${segments.join('/')} has no route handler in apps/app`)
    assert.ok(methods!.includes(method), `/${segments.join('/')} does not export ${method}`)
  }
})

test('the route tree covers the app api directory', () => {
  assert.ok(existsSync(join(appApiRoot, 'v1', 'workspaces', 'route.ts')))
  assert.ok(routes.has('v1/workspaces'))
  assert.ok(routes.has('v1/workspaces/current'))
  assert.ok(routes.has('v1/approvals/:param/decide'))
  assert.ok(routes.has('auth/**'), 'the better-auth catch-all must serve /api/auth/* calls')
})
