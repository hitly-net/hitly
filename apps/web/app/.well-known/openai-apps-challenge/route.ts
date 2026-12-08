import { openaiAppsChallengeResponse } from '@/lib/openai-apps-challenge'

/**
 * OpenAI Apps directory domain verification. Public: no auth, no cookies, no
 * workspace context. The body is the bare HITLY_OPENAI_APPS_CHALLENGE_TOKEN,
 * built in lib/openai-apps-challenge.ts.
 *
 * Deliberately NOT `revalidate = false` like the neighbouring discovery routes
 * (security.txt, llms.txt, agents.md): the token is set per deployment at
 * runtime, so the response has to be built per request — a build-time snapshot
 * would bake in the pre-configuration 404.
 */
export const dynamic = 'force-dynamic'

export function GET() {
  return openaiAppsChallengeResponse()
}
