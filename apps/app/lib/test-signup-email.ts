/**
 * Test-only wrapper around better-auth's `signUpEmail` for fixtures that must
 * carry the #335 age-confirmation flag.
 *
 * better-auth types the sign-up body with only the fields it knows about;
 * `ageConfirmed` is an app-level flag that the server reads from the endpoint
 * context in `lib/auth.ts` (and strips before insert), so it is invisible to
 * the generated body type. This helper funnels the one unavoidable cast
 * through a single narrow place instead of scattering it across fixtures.
 */
export function signUpEmail(
  api: { signUpEmail: unknown },
  input: { body: Record<string, unknown>; asResponse?: boolean; returnHeaders?: boolean },
): Promise<unknown> {
  const call = api.signUpEmail as (i: typeof input) => Promise<unknown>
  return call(input)
}
