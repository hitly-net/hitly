/**
 * Shared validator for post-login return URLs (hitly#353).
 *
 * A `next` (or better-auth `callbackURL`) parameter must always be a same-site
 * relative path with an optional query string. Anything that could send the
 * browser off-site — absolute URLs, protocol-relative `//host`, backslash
 * forms `/\host` and `\/host`, their percent-encoded variants, other schemes,
 * CR/LF injection — is rejected, and the caller falls back to its own default
 * page (typically the inbox).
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
 * Shape checks applied to the raw value and to every percent-decoded round,
 * so `/` + `%2f%2fevil.example` is rejected even though its raw form looks
 * like an ordinary path.
 */
function isSameSiteShape(candidate: string): boolean {
  // Exactly one leading slash: rejects `inbox`, `://host` and `//host`.
  if (!candidate.startsWith('/') || candidate.startsWith('//')) return false
  // Backslashes are what `/\host` and `\/host` are made of; legitimate URLs
  // percent-encode them, so a bare one (raw or decoded) is treated as hostile.
  if (candidate.includes('\\')) return false
  // CR/LF (header injection) and any other control character.
  if (hasControlCharacter(candidate)) return false
  // A colon in the first path segment is a smuggled scheme (`javascript:`…),
  // including forms that slipped past a leading-slash check after decoding.
  const queryOrFragment = candidate.search(/[?#]/)
  const pathname = queryOrFragment === -1 ? candidate : candidate.slice(0, queryOrFragment)
  if (pathname.includes(':')) return false
  // Let the WHATWG parser have the final say: after normalisation (backslashes
  // folded to slashes, controls dropped) the value must still be origin-relative.
  try {
    return new URL(candidate, DUMMY_BASE).origin === DUMMY_BASE
  } catch {
    return false
  }
}

/**
 * Returns `value` unchanged when it is a safe same-site return path
 * (including its query string), or `undefined` when it is anything else.
 * Callers apply their own fallback when they get `undefined`.
 *
 * Judgement order (hitly#367): fully decode (bounded, fail closed) → shape
 * checks per round → normalise with the WHATWG parser (dot segments resolved,
 * backslashes folded) → reject host-escaping (`//host`, `/\host`) and login
 * forms on the *normalised* pathname. Safe values are returned unchanged,
 * not normalised, so `/./inbox` stays `/./inbox`.
 */
export function safeReturnPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (value.length === 0 || value.length > MAX_RETURN_LENGTH) return undefined
  if (!isSameSiteShape(value)) return undefined

  // Fully decode (`%252f` → `%2f` → `/`) and re-check every round, so encoded
  // `//`, `\`, control characters and schemes cannot hide behind escaping.
  let decoded = value
  for (let round = 0; round < MAX_DECODE_ROUNDS; round++) {
    let next: string
    try {
      next = decodeURIComponent(decoded)
    } catch {
      return undefined // malformed % escapes
    }
    if (next === decoded) return judgeNormalised(decoded, value)
    decoded = next
    if (!isSameSiteShape(decoded)) return undefined
  }
  return undefined // never reached a fixed point; treat as junk
}

/**
 * Structural checks that only make sense after dot-segment resolution, run
 * against the fully decoded value: WHATWG normalises `/a/..//evil` and
 * `/.%2f/evil` (decoded `/a/..//evil`, `/.//evil`) to a pathname starting
 * with `//`, which a relative-URL consumer would read as `//evil` — off-site.
 * The login loop guard lives here too so `/./login` and `/a/../login` cannot
 * loop sign-in behind harmless-looking segments.
 */
function judgeNormalised(decoded: string, value: string): string | undefined {
  let pathname: string
  try {
    pathname = new URL(decoded, DUMMY_BASE).pathname
  } catch {
    return undefined
  }
  if (pathname.startsWith('//') || pathname.startsWith('/\\')) return undefined
  if (pathname === LOGIN_PATH || pathname.startsWith(`${LOGIN_PATH}/`)) return undefined
  return value
}
