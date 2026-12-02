import { createMDX } from 'fumadocs-mdx/next'
import { applyCliTelemetryDisabled } from '../../scripts/disable-cli-telemetry.mjs'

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

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  allowedDevOrigins: ['localhost', '127.0.0.1'],
  transpilePackages: ['@hitly/core', '@hitly/ui', 'mermaid'],
  agentRules: false,
  redirects: async () => WEB_REDIRECTS.map((r) => ({ ...r })),
}

export default withMDX(config)
