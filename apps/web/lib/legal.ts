import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import GithubSlugger from 'github-slugger'

/**
 * Legal documents for HITLy Cloud, published as marketing pages.
 *
 * The markdown files under content/legal/ are the Legal-approved texts.
 * They are rendered verbatim (headings get GitHub-compatible anchor ids so
 * deep links like /terms#6-billing-terms work). Do not edit the wording in
 * code; change the markdown files (via Legal review) instead.
 */
export type LegalDocFile =
  | 'privacy'
  | 'terms'
  | 'aup'
  | 'dpa'
  | 'subprocessors'
  | 'account-deletion'
  | 'legal-notice'

export type LegalDocMeta = {
  title: string
  route: string
  /** Document version, or null while the [VERSION] placeholder is unfilled. */
  version: string | null
  /** Effective date, or null while the [EFFECTIVE DATE] placeholder is unfilled. */
  effective: string | null
}

export type LegalDoc = LegalDocMeta & { body: string }

/** Route each legal document is published at. */
export const LEGAL_ROUTES: Record<LegalDocFile, string> = {
  privacy: '/privacy',
  terms: '/terms',
  aup: '/aup',
  dpa: '/dpa',
  subprocessors: '/subprocessors',
  'account-deletion': '/account-deletion',
  'legal-notice': '/legal',
}

/** The seven legal routes, in footer order. */
export const LEGAL_PAGE_PATHS = [
  '/terms',
  '/privacy',
  '/aup',
  '/dpa',
  '/subprocessors',
  '/account-deletion',
  '/legal',
] as const

/** Company line used in the site footer (from the Legal-approved legal notice). */
export const LEGAL_FOOTER_COPY =
  '© 2026 Metaspan Ltd, trading as HITLy™. Registered in England and Wales, company no. 13641200. Registered office: 3 Saxon Way West, Corby NN18 9EZ.'

/** Split around the company number so the footer can link it to Companies House. */
export const LEGAL_FOOTER_COMPANY_PREFIX =
  '© 2026 Metaspan Ltd, trading as HITLy™. Registered in England and Wales, company no.'
export const COMPANY_NUMBER = '13641200'
export const LEGAL_FOOTER_COMPANY_SUFFIX =
  '. Registered office: 3 Saxon Way West, Corby NN18 9EZ.'

export const SUPPORT_EMAIL = 'support@hitly.net'

/** An unfilled authoring placeholder such as [VERSION], [EFFECTIVE DATE] or [APPLIES-FROM DATE]. */
const PLACEHOLDER = /^\[[A-Z][A-Z0-9 -]*\]$/

/** Body-level publish-time marker filled from LEGAL_<FILE>_APPLIES_FROM at deploy. */
const APPLIES_FROM_MARKER = '[APPLIES-FROM DATE]'

/**
 * Publish-time values. Legal ships the texts with [VERSION] and
 * [EFFECTIVE DATE] as authoring placeholders; Ops sets the real values at
 * deploy time via the LEGAL_VERSION and LEGAL_EFFECTIVE_DATE environment
 * variables (set them at build and run time). Each document can also be
 * overridden on its own with a per-document variable named after its file:
 * LEGAL_PRIVACY_VERSION, LEGAL_TERMS_EFFECTIVE_DATE, LEGAL_AUP_VERSION, and
 * so on (file name uppercased, dashes as underscores). Resolution order per
 * field: per-document variable, then the global variable, then the
 * frontmatter. When every candidate is unset, the corresponding line renders
 * nothing — the raw bracket text is never published. Dynamic key access
 * keeps bundlers from inlining the value at build time.
 */
function publishTimeValue(envNames: string[], frontmatterValue: string | null): string | null {
  for (const envName of envNames) {
    const fromEnv = process.env[envName]?.trim()
    if (fromEnv && !PLACEHOLDER.test(fromEnv)) return fromEnv
  }
  return frontmatterValue
}

/**
 * A standalone placeholder line (e.g. "Last updated: [EFFECTIVE DATE]" in
 * the subprocessor list) is an authoring marker, not content: drop the line
 * instead of publishing an unfilled bracket. Placeholders embedded inside
 * sentences stay verbatim for Legal to fill (listed in the publish RESULT).
 */
function stripPlaceholderLines(body: string): string {
  return body
    .split('\n')
    .filter((line) => !/^Last updated:\s*\[[A-Z][A-Z0-9 ]*\]\s*$/.test(line.trim()))
    .join('\n')
}

function parseFrontmatter(raw: string): { meta: LegalDocMeta; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(raw)
  const meta: LegalDocMeta = { title: '', route: '', version: null, effective: null }
  if (!match) return { meta, body: raw }
  for (const line of match[1].split('\n')) {
    const kv = /^(\w+):\s*"?(.*?)"?\s*$/.exec(line)
    if (!kv) continue
    const [, key, value] = kv
    const clean = value.trim()
    if (key === 'title') meta.title = clean
    else if (key === 'route') meta.route = clean
    else if (key === 'version') meta.version = PLACEHOLDER.test(clean) ? null : clean
    else if (key === 'effective') meta.effective = PLACEHOLDER.test(clean) ? null : clean
  }
  return { meta, body: raw.slice(match[0].length) }
}

/**
 * The applies-from note in terms.md and aup.md carries the single
 * body-level marker [APPLIES-FROM DATE]. Ops sets the date at deploy time
 * via the per-document variable LEGAL_<FILE>_APPLIES_FROM (for example
 * LEGAL_TERMS_APPLIES_FROM); there is no global fallback, since each
 * document's note is version-specific. Fail closed: if a document contains
 * the marker and the variable is unset (or is itself a bracket placeholder),
 * loading throws, so neither the build nor a render can publish the
 * unfilled marker. Documents without the marker are returned untouched.
 */
function fillAppliesFrom(body: string, file: LegalDocFile, envPrefix: string): string {
  if (!body.includes(APPLIES_FROM_MARKER)) return body
  const value = publishTimeValue([`${envPrefix}_APPLIES_FROM`], null)
  if (!value) {
    throw new Error(
      `${file}.md contains ${APPLIES_FROM_MARKER} but ${envPrefix}_APPLIES_FROM is not set — refusing to publish the unfilled marker`,
    )
  }
  return body.split(APPLIES_FROM_MARKER).join(value)
}

/** Load a legal document from content/legal/<file>.md. */
export function loadLegalDoc(file: LegalDocFile): LegalDoc {
  const path = join(process.cwd(), 'content', 'legal', `${file}.md`)
  const raw = readFileSync(path, 'utf8')
  const { meta, body } = parseFrontmatter(raw)
  const envPrefix = `LEGAL_${file.toUpperCase().replace(/-/g, '_')}`
  return {
    ...meta,
    version: publishTimeValue([`${envPrefix}_VERSION`, 'LEGAL_VERSION'], meta.version),
    effective: publishTimeValue([`${envPrefix}_EFFECTIVE_DATE`, 'LEGAL_EFFECTIVE_DATE'], meta.effective),
    body: fillAppliesFrom(stripPlaceholderLines(body), file, envPrefix),
  }
}

/**
 * GitHub-compatible heading slug (same algorithm the Legal team's anchors
 * are written against, e.g. "6. Billing Terms" -> "6-billing-terms").
 * Use one GithubSlugger instance per document so duplicate headings get
 * -1, -2 suffixes exactly like GitHub does.
 */
export function headingSlugger(): GithubSlugger {
  return new GithubSlugger()
}
