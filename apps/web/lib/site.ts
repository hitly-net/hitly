import { integrationsSource, publishedPosts, source } from '@/lib/source'
import type { Metadata, MetadataRoute } from 'next'

/** Canonical public origin. Everything SEO-facing is built from this. */
export const SITE_URL = 'https://hitly.net'

/** Marketing routes that should appear in the sitemap, in nav order. */
export const MARKETING_ROUTES = [
  '/',
  '/pricing',
  '/blog',
  '/support',
  '/privacy',
  '/terms',
  '/aup',
  '/dpa',
  '/subprocessors',
  '/account-deletion',
  '/legal',
] as const

/**
 * Plain-text routes the agent guides serve (see lib/agents.ts and lib/llms.ts).
 * They link to each other, so link validation treats them as known-good even
 * though they are not indexable pages and stay out of the sitemap.
 */
export const AGENT_ROUTES = [
  '/agents.md',
  '/agents.txt',
  '/llms.txt',
  '/llms-full.txt',
  '/sitemap.xml',
] as const

/**
 * Relative URL → absolute https://hitly.net URL, joined by exactly one '/'.
 * Tolerates a missing leading slash, stray leading/trailing slashes, and the
 * root ('/' or ''), so a bare path like 'legal' can never render as
 * 'https://hitly.netlegal' (issue #272). Interior slashes are preserved.
 */
export function absoluteUrl(path: string): string {
  const clean = path.replace(/^\/+/, '').replace(/\/+$/, '')
  return clean === '' ? SITE_URL : `${SITE_URL}/${clean}`
}

/**
 * Default social preview (issue #266): a real screenshot of the HITLy
 * inbox, shared by the root layout and every marketing, docs, integrations
 * and blog page so link previews always show the product itself instead of
 * each crawler improvising one. Stored at 2× (displayed 1200×630) so cards
 * stay sharp on retina displays.
 */
export const MARKETING_IMAGE = {
  path: '/marketing/og-default.png',
  alt: 'The HITLy approval inbox listing agent work items awaiting a human decision',
  width: 2400,
  height: 1260,
} as const

/**
 * The og:image / twitter:image tags every public page shares. The URL is
 * made absolute with the same joiner the canonicals use, so crawlers never
 * resolve a relative image URL themselves. Tests pin that the asset exists
 * under apps/web/public and that its real pixels match the pinned size.
 */
export const socialPreview = {
  card: 'summary_large_image' as const,
  images: [
    {
      url: absoluteUrl(MARKETING_IMAGE.path),
      alt: MARKETING_IMAGE.alt,
      width: MARKETING_IMAGE.width,
      height: MARKETING_IMAGE.height,
    },
  ],
}

/**
 * Indexable docs/integration pages, straight from the fumadocs sources.
 * Generated from source so new pages (and their meta.json entries) are
 * picked up automatically with no manual list to keep in sync.
 */
export function docsPaths(): string[] {
  return [...source.getPages(), ...integrationsSource.getPages()].map((page) =>
    page.url.replace(/\/$/, ''),
  )
}

/**
 * Indexable published blog posts. Drafts stay out of the sitemap (and the
 * pages themselves 404 — see app/blog/[slug]/page.tsx).
 */
export function blogPaths(): string[] {
  return publishedPosts().map((post) => post.url.replace(/\/$/, ''))
}

export function buildSitemap(): MetadataRoute.Sitemap {
  const urls = [...MARKETING_ROUTES, ...docsPaths(), ...blogPaths()]
  return urls.map((path) => ({ url: absoluteUrl(path), changeFrequency: 'monthly' }))
}

/**
 * Paths kept out of crawlers: API endpoints, the /cloud redirect to the
 * HITLy™ Cloud app, and the self-hosted app's authenticated surfaces
 * (login, inbox, project/settings pages).
 */
export const DISALLOWED_ROUTES = [
  '/api/',
  '/cloud',
  '/inbox',
  '/projects',
  '/settings',
  '/connections',
  '/audit',
  '/invite',
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/verify-email-change',
] as const

export function buildRobots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: [...DISALLOWED_ROUTES] },
    sitemap: `${SITE_URL}/sitemap.xml`,
  }
}

/**
 * Shared metadata for marketing pages: absolute canonical URL plus basic
 * OpenGraph tags. metadataBase on the root layout makes Next resolve the
 * canonical/OG URLs against https://hitly.net.
 */
export function marketingMeta(options: {
  title?: string
  description: string
  path: string
}): Metadata {
  const url = absoluteUrl(options.path)
  return {
    ...(options.title === undefined ? {} : { title: options.title }),
    description: options.description,
    alternates: { canonical: url },
    openGraph: {
      type: 'website',
      url,
      images: socialPreview.images,
      ...(options.title === undefined
        ? {}
        : { title: `${options.title} — HITLy`, siteName: 'HITLy' }),
    },
    // Large-image card on every marketing leaf (issue #266). Per-page
    // twitter:title (soft S3): without it the card on every marketing leaf
    // shows the layout-wide 'HITLy'.
    twitter: {
      card: socialPreview.card,
      images: socialPreview.images,
      ...(options.title === undefined ? {} : { title: `${options.title} — HITLy` }),
    },
  }
}

/** Canonical + OG + twitter metadata for a fumadocs page (docs or integrations). */
export function docPageMeta(page: {
  url: string
  data: { title: string; description?: string }
}): Metadata {
  const url = absoluteUrl(page.url.replace(/\/$/, ''))
  // A page titled 'HITLy' (the /docs index) must not be rendered as
  // 'HITLy — HITLy': the template would brand it twice (soft S4).
  const bare = page.data.title === 'HITLy'
  const pageTitle: Metadata['title'] = bare ? { absolute: 'HITLy' } : page.data.title
  const ogTitle = bare ? 'HITLy' : `${page.data.title} — HITLy`
  return {
    title: pageTitle,
    description: page.data.description,
    alternates: { canonical: url },
    openGraph: {
      type: 'article',
      url,
      title: ogTitle,
      siteName: 'HITLy',
      images: socialPreview.images,
    },
    // Per-page twitter:title (soft S3) + large-image card (issue #266).
    twitter: { card: socialPreview.card, title: ogTitle, images: socialPreview.images },
  }
}
