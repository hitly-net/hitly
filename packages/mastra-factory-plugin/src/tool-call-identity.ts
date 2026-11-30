import { createHash } from 'node:crypto'

/**
 * Tool-call identity for gate mirroring (hitly-net/hitly#225).
 *
 * Factory hands the plugin the `afterToolCall` hook context built by
 * `@mastra/core`'s tool-hook wrappers: `{ toolName, input, context, output,
 * error }`. It carries NO top-level `toolCallId`; the real id lives nested in
 * the execute context (`context.agent.toolCallId`, where core itself reads it).
 * Reading only the top-level field made every gate fall back to a shared
 * literal `'unknown'`, collapsing all suspends of a session into one HITLy
 * item. This module is the single source of truth for:
 *
 * - extracting the real id from every place the host may carry it, and
 * - minting synthetic ids (`hitly-synth:` prefixed) when the host carries
 *   none, so each distinct suspend is distinct and stable across passes.
 */

/** Prefix marking an id as plugin-minted, never a host tool-call id. */
export const SYNTHETIC_TOOL_CALL_PREFIX = 'hitly-synth:'

/** The legacy shared fallback. Treated exactly like a synthetic id: never a
 *  real address, never trusted for parked-call matching. */
export const LEGACY_UNKNOWN_TOOL_CALL_ID = 'unknown'

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * The real Factory tool-call id, if the observer payload carries one.
 * Checks the (historical) top-level field first, then the nested execute
 * context where the host actually puts it.
 */
export function extractToolCallId(toolContext: unknown): string | undefined {
  if (typeof toolContext !== 'object' || toolContext === null) return undefined
  const record = toolContext as Record<string, unknown>
  const top = nonEmptyString(record.toolCallId)
  if (top) return top
  const context = record.context
  if (typeof context !== 'object' || context === null) return undefined
  const ctx = context as Record<string, unknown>
  const direct = nonEmptyString(ctx.toolCallId)
  if (direct) return direct
  const agent = ctx.agent
  if (typeof agent === 'object' && agent !== null) {
    return nonEmptyString((agent as Record<string, unknown>).toolCallId)
  }
  return undefined
}

/** Deterministic JSON: object keys sorted, so equal inputs hash equal across
 *  processes and passes. Returns undefined for values that cannot be
 *  serialized (functions, symbols, circular structures, BigInt). */
export function stableStringify(value: unknown): string | undefined {
  // A true cycle makes the whole value non-stably-serializable: we bail out
  // entirely rather than silently emitting a lossy `{}` for the cyclic node.
  const cycle = Symbol('hitly-stable-cycle')
  const path = new Set<object>()
  const walk = (current: unknown): string | undefined => {
    if (current === null) return 'null'
    switch (typeof current) {
      case 'string':
        return JSON.stringify(current)
      case 'number':
        return Number.isFinite(current) ? String(current) : undefined
      case 'boolean':
        return String(current)
      case 'undefined':
      case 'function':
      case 'symbol':
      case 'bigint':
        return undefined
      default:
        break
    }
    const object = current as object
    if (path.has(object)) throw cycle
    path.add(object)
    try {
      if (Array.isArray(object)) {
        const items: string[] = []
        for (const item of object) {
          const rendered = walk(item)
          items.push(rendered ?? 'null')
        }
        return `[${items.join(',')}]`
      }
      const record = object as Record<string, unknown>
      const parts: string[] = []
      for (const key of Object.keys(record).sort()) {
        const rendered = walk(record[key])
        if (rendered !== undefined) parts.push(`${JSON.stringify(key)}:${rendered}`)
      }
      return `{${parts.join(',')}}`
    } catch (error) {
      if (error === cycle) throw error
      return undefined
    } finally {
      path.delete(object)
    }
  }
  try {
    return walk(value)
  } catch (error) {
    if (error === cycle) return undefined
    return undefined
  }
}

/** sha256 of the stable serialization of an input, or undefined when the
 *  input cannot be serialized. */
export function inputFingerprint(input: unknown): string | undefined {
  const stable = stableStringify(input)
  if (stable === undefined) return undefined
  return createHash('sha256').update(stable).digest('hex')
}

export function syntheticToolCallId(fingerprint: string, nonce: number | string): string {
  return `${SYNTHETIC_TOOL_CALL_PREFIX}${fingerprint}:${nonce}`
}

/** True when the id was minted by this plugin (or is the legacy fallback) and
 *  therefore must never be handed to the host as a parked-call address. */
export function isUnusableToolCallId(toolCallId: string | undefined): boolean {
  if (!toolCallId) return true
  return toolCallId === LEGACY_UNKNOWN_TOOL_CALL_ID || toolCallId.startsWith(SYNTHETIC_TOOL_CALL_PREFIX)
}

/** The nonce encoded in a synthetic id minted by {@link syntheticToolCallId}. */
export function syntheticNonceOf(toolCallId: string): number | undefined {
  if (!toolCallId.startsWith(SYNTHETIC_TOOL_CALL_PREFIX)) return undefined
  const nonce = Number(toolCallId.slice(toolCallId.lastIndexOf(':') + 1))
  return Number.isInteger(nonce) && nonce > 0 ? nonce : undefined
}
