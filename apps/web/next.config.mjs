import { createMDX } from 'fumadocs-mdx/next'
import { applyCliTelemetryDisabled } from '../../scripts/disable-cli-telemetry.mjs'
import { securityHeaderRules } from '../../scripts/security-headers.mjs'

applyCliTelemetryDisabled()

const withMDX = createMDX()

/**
 * Route redirects. /terms/billing was retired when the full Terms of
 * Service shipped: the Billing Terms are section 6 of /terms, and Stripe
 * Checkout's terms-of-service link must point at
 * https://hitly.net/terms#6-billing-terms (or this redirect).
 * /cloud was the waitlist-era placeholder on the marketing site; HITLy™
 * Cloud is now self-serve at cloud.hitly.net, so /cloud forwards there.
 */
export const WEB_REDIRECTS = [
  { source: '/terms/billing', destination: '/terms#6-billing-terms', permanent: false },
  { source: '/cloud', destination: 'https://cloud.hitly.net', permanent: true },
  // Interim for issue #268: Cloud links point at the canonical /legal/<page>
  // URLs now; until the legal pages move under /legal, forward to the current
  // top-level routes. Remove these when #268 ships the /legal/<page> pages.
  { source: '/legal/privacy', destination: '/privacy', permanent: false },
  { source: '/legal/terms', destination: '/terms', permanent: false },
]

/**
 * Next's app router matches paths case-sensitively, so an agent that follows
 * the AGENTS.md convention (https://hitly.net/AGENTS.md) would 404 against the
 * lowercase route folder. Rewrite the uppercase spelling onto the same handler
 * instead of adding a case-variant route folder, which collides with
 * app/agents.md on case-insensitive filesystems. /AGENTS.txt is covered too:
 * the guide is served identically at /agents.txt.
 */
export const WEB_REWRITES = [
  { source: '/AGENTS.md', destination: '/agents.md' },
  { source: '/AGENTS.txt', destination: '/agents.txt' },
]

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  allowedDevOrigins: ['localhost', '127.0.0.1'],
  transpilePackages: ['@hitly/core', '@hitly/ui', 'mermaid'],
  agentRules: false,
  redirects: async () => WEB_REDIRECTS.map((r) => ({ ...r })),
  rewrites: async () => WEB_REWRITES.map((r) => ({ ...r })),
  // telemetryGated: the Plausible origin enters the CSP only when
  // lib/telemetry.ts would actually load the script (the marketing telemetry
  // switch plus both NEXT_PUBLIC_PLAUSIBLE_* set), so a telemetry-off build
  // carries no third-party origin. Prod builds only; see scripts/security-headers.mjs.
  headers: async () => securityHeaderRules(process.env, { telemetryGated: true }),
}

export default withMDX(config)
