/**
 * Shared validator for post-login return URLs (hitly#353 / hitly#367).
 *
 * A `next` (or better-auth `callbackURL`) parameter must always be a same-site
 * relative path with an optional query string. Anything that could send the
 * browser off-site — absolute URLs, protocol-relative `//host`, backslash
 * forms `/\host` and `\/host`, their percent-encoded variants, other schemes,
 * CR/LF injection, or path forms that normalise to those — is rejected, and
 * the caller falls back to its own default page (typically the inbox).
 *
 * Validation order (hitly#367 §6):
 *   1. bounded full percent-decode (fail closed)
 *   2. WHATWG normalise (backslash as slash, dot-segments resolved)
 *   3. reject a normalised path that starts with `//` or `/\`
 *   4. apply the `/login` loop guard to the normalised path
 *
 * Safe input is returned unchanged (not the normalised string).
 *
 * This module is the single source of truth for the rule. It is imported by
 * server code (proxy, server actions, route handlers, server components) and
 * may also be imported by client components as defence-in-depth; it has no
 * server-only imports.
 */

/** Return URLs longer than this are treated as junk (AC: over-long values). */
const MAX_RETURN_LENGTH = 2048

/**
 * Dummy origin used to let the WHATWG URL parser normalise the candidate.
 * WHATWG treats `\` like `/` and strips control characters, so comparing the
 * resolved origin against this base catches host-escaping forms that
 * string checks alone could miss.
 */
const DUMMY_BASE = 'http://next.invalid'

/** Sign-in pages must never be a return target, or login would loop. */
const LOGIN_PATH = '/login'

/** Bound the percent-decoding loop against pathological encodings. */
const MAX_DECODE_ROUNDS = 10

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/**
 * Fully percent-decode `value`, re-checking that each round stays a same-site
 * shape candidate. Malformed escapes and never-converging encodings fail closed.
 */
function fullyDecode(value: string): string | undefined {
  let decoded = value
  for (let round = 0; round < MAX_DECODE_ROUNDS; round++) {
    if (hasControlCharacter(decoded)) return undefined
    // Legitimate URLs percent-encode backslashes; a bare one (raw or decoded)
    // is treated as hostile before WHATWG can fold it into a slash.
    if (decoded.includes('\\')) return undefined
    // Exactly one leading slash: rejects `inbox`, `://host` and `//host`.
    if (!decoded.startsWith('/') || decoded.startsWith('//')) return undefined
    // A colon in the first path segment is a smuggled scheme (`javascript:`…).
    const queryOrFragment = decoded.search(/[?#]/)
    const pathname = queryOrFragment === -1 ? decoded : decoded.slice(0, queryOrFragment)
    if (pathname.includes(':')) return undefined

    let next: string
    try {
      next = decodeURIComponent(decoded)
    } catch {
      return undefined // malformed % escapes
    }
    if (next === decoded) return decoded
    decoded = next
  }
  return undefined // never reached a fixed point; treat as junk
}

/**
 * Returns `value` unchanged when it is a safe same-site return path
 * (including its query string), or `undefined` when it is anything else.
 * Callers apply their own fallback when they get `undefined`.
 */
export function safeReturnPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (value.length === 0 || value.length > MAX_RETURN_LENGTH) return undefined

  const decoded = fullyDecode(value)
  if (decoded === undefined) return undefined

  // WHATWG normalise: backslash→slash, dot-segments resolved, controls dropped.
  let normalised: URL
  try {
    normalised = new URL(decoded, DUMMY_BASE)
  } catch {
    return undefined
  }
  // Host-escaping forms (`/\evil`, `/..//evil`) change the origin or leave a
  // protocol-relative pathname; both are rejected.
  if (normalised.origin !== DUMMY_BASE) return undefined
  const normalisedPath = normalised.pathname
  if (normalisedPath.startsWith('//') || normalisedPath.startsWith('/\\')) return undefined
  // Login pages as a return target would send the user back to sign-in —
  // judged on the normalised path so `/./login` and `/a/../login` are caught.
  if (normalisedPath === LOGIN_PATH || normalisedPath.startsWith(`${LOGIN_PATH}/`)) {
    return undefined
  }

  // Safe input is returned unchanged, not the normalised string.
  return value
}
