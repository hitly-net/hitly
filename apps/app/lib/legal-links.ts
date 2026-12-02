/**
 * Canonical marketing-site legal URLs, linked from Cloud (issue #269).
 *
 * Deliberately NOT derived from WEB_URL: NEXT_PUBLIC_WEB_URL can point at a
 * staging or development origin, and Legal/Privacy are legal notices that must
 * always resolve to the public site (same precedent as the sign-up consent
 * line). Legal points at /legal (the legal notice today, the legal hub once
 * #268 lands); /legal/<page> is served by interim redirects in
 * apps/web/next.config.mjs until #268 moves the pages under /legal.
 */
export const LEGAL_NOTICE_URL = 'https://hitly.net/legal'
export const PRIVACY_URL = 'https://hitly.net/legal/privacy'
export const TERMS_URL = 'https://hitly.net/legal/terms'
