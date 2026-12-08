/**
 * OpenAI Apps / ChatGPT directory domain-verification challenge, served
 * publicly at /.well-known/openai-apps-challenge on the marketing host.
 *
 * OpenAI shows a token when an MCP-backed app is submitted to the directory
 * and requires that `GET /.well-known/openai-apps-challenge` on the connector
 * origin (or an allowed parent domain) return exactly that token as plain
 * text: no auth, no redirect, no JSON or HTML wrapper. The token is generated
 * per submission, so it arrives as runtime configuration
 * (HITLY_OPENAI_APPS_CHALLENGE_TOKEN) rather than as committed content; unset
 * or blank means this deployment is not in a submission and answers 404.
 *
 * Unlike lib/security-txt.ts the response is never cached: a cached 404 taken
 * before the token was set, or a cached token from a previous submission,
 * would silently fail verification until the cache expired.
 */

/** Environment variable holding the token OpenAI shows for this submission. */
export const OPENAI_APPS_CHALLENGE_ENV = 'HITLY_OPENAI_APPS_CHALLENGE_TOKEN'

type Env = Record<string, string | undefined>

/**
 * The configured token, trimmed of surrounding whitespace (a stray newline or
 * space from a secrets file would otherwise fail OpenAI's byte comparison).
 * Whitespace-only counts as unset.
 */
export function openaiAppsChallengeToken(env: Env = process.env): string | undefined {
  const token = env[OPENAI_APPS_CHALLENGE_ENV]?.trim()
  return token ? token : undefined
}

/**
 * The challenge response: 200 with the token as the entire body, or 404 with
 * no body when unconfigured. Never a redirect — OpenAI's checker does not
 * follow one, and the in-app 404 page would not verify anything.
 */
export function openaiAppsChallengeResponse(env: Env = process.env): Response {
  const token = openaiAppsChallengeToken(env)
  if (!token) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }
  return new Response(token, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}
