/**
 * Client-side navigation seam (browser-only). Component tests inject their
 * own implementation instead of stubbing window.location, which jsdom makes
 * non-configurable — same injectable-impl convention as `fetchImpl` in
 * lib/mfa.ts.
 */
export function navigateTo(path: string) {
  window.location.href = path
}
