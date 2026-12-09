import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

await import('./test/preload.mjs')

const {
  LEGAL_ROUTES,
  LEGAL_PAGE_PATHS,
  LEGAL_FOOTER_COPY,
  SUPPORT_EMAIL,
  loadLegalDoc,
  headingSlugger,
} = await import('@/lib/legal')
const { MARKETING_ROUTES, buildSitemap, buildRobots, absoluteUrl } = await import('@/lib/site')
const { WEB_REDIRECTS } = await import('../next.config.mjs')
const { getNavTree } = await import('@/lib/source')
const { COMPLETED_RETENTION_DAYS, PRICING_LIMITS } = await import('@hitly/core')

const FILES = [
  'privacy',
  'terms',
  'aup',
  'dpa',
  'subprocessors',
  'account-deletion',
  'legal-notice',
] as const

const CONTENT_DIR = join(process.cwd(), 'content', 'legal')

/** Case-sensitive markers Legal forbids on published pages. */
const FORBIDDEN_EXACT = ['®', 'INTERNAL', '[CONFIRM', '[VAT']
/** Case-insensitive internal-host words Legal forbids on every page. */
const FORBIDDEN_WORDS = ['cloud-test', 'interweb', 'spark', 'qnap']
/**
 * n8n is banned on every page, with no exceptions: the one Legal-approved
 * mention (the early-access waitlist subprocessor row) went away when the
 * marketing waitlist form was removed. Every URL/hostname/webhook form
 * fails too.
 */
/**
 * The UK registered trade mark sentence is the ONE place where ® is
 * permitted (r9.8). Legal-notice.md carries this exact sentence;
 * everywhere else ® remains forbidden.
 */
const APPROVED_REGISTERED_MARK_SENTENCE =
  'HITLy® is a registered trade mark of Metaspan Ltd in the United Kingdom (UK00004435292). Other names and logos belong to their owners.'
/** URL / hostname / webhook forms of n8n are banned everywhere, no exceptions. */
const N8N_URL_FORMS = [/\bn8n[._-]\w+/i, /https?:\/\/\S*n8n\S*/i, /\bn8n\.io\b/i]
const RFC1918 = /\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/

/** Remove the single Legal-approved registered mark sentence (legal-notice only) before scanning. */
function withoutApprovedRegisteredMarkSentence(text: string, file: string): string {
  if (file !== 'legal-notice') return text
  const stripped = text.replace(APPROVED_REGISTERED_MARK_SENTENCE, '')
  assert.notEqual(stripped, text, 'legal-notice.md must carry the approved registered mark sentence')
  return stripped
}

function assertClean(text: string, where: string) {
  for (const marker of FORBIDDEN_EXACT) {
    assert.ok(!text.includes(marker), `${where} must not contain "${marker}"`)
  }
  for (const word of FORBIDDEN_WORDS) {
    assert.ok(
      !new RegExp(`\\b${word}\\b`, 'i').test(text),
      `${where} must not mention "${word}"`,
    )
  }
  // n8n: banned outright except the one approved subprocessor row.
  assert.ok(!/\bn8n\b/i.test(text), `${where} must not mention "n8n" (outside the approved subprocessor row)`)
  const ip = RFC1918.exec(text)
  assert.ok(!ip, `${where} must not contain an RFC1918 IP (found ${ip?.[0]})`)
}

/** Everything a page can put on the wire besides the markdown body. */
function renderedSurface(doc: { title: string; body: string; version: string | null; effective: string | null }): string {
  const footer = [doc.version ? `Version ${doc.version}` : null, doc.effective ? `Effective ${doc.effective}` : null]
    .filter(Boolean)
    .join(' · ')
  return [doc.title, doc.body, footer, LEGAL_FOOTER_COPY].join('\n')
}

test('every legal document exists and has frontmatter with title and route', () => {
  for (const file of FILES) {
    assert.ok(existsSync(join(CONTENT_DIR, `${file}.md`)), `content/legal/${file}.md missing`)
    const doc = loadLegalDoc(file)
    assert.ok(doc.title.length > 0, `${file}: frontmatter title`)
    assert.equal(doc.route, LEGAL_ROUTES[file], `${file}: frontmatter route`)
    assert.ok(doc.body.trim().startsWith('# '), `${file}: body starts with an h1`)
  }
})

test('published legal texts contain no forbidden markers, hosts or private IPs', () => {
  for (const file of FILES) {
    const raw = readFileSync(join(CONTENT_DIR, `${file}.md`), 'utf8')
    // URL/hostname/webhook forms of n8n are banned on every file.
    for (const re of N8N_URL_FORMS) {
      const hit = re.exec(raw)
      assert.ok(!hit, `${file}.md must not contain an n8n URL/hostname form (found ${hit?.[0]})`)
    }
    const stripped = withoutApprovedRegisteredMarkSentence(raw, file)
    assertClean(stripped, `${file}.md`)
  }
})

test('no legal document mentions n8n', () => {
  // The one Legal-approved mention (the waitlist subprocessor row) was
  // removed with the marketing waitlist form; n8n is now banned outright.
  for (const file of FILES) {
    const text = readFileSync(join(CONTENT_DIR, `${file}.md`), 'utf8')
    assert.ok(!/\bn8n\b/i.test(text), `${file}.md must not mention n8n`)
  }
})

test('legal-notice ships the approved VAT number', () => {
  const doc = loadLegalDoc('legal-notice')
  assert.match(doc.body, /VAT number: GB 420056447/)
  assert.ok(!doc.body.includes('delete this line'), 'placeholder line replaced')
})

test('legal-notice states the UK trade mark as registered (r9.8)', () => {
  const body = loadLegalDoc('legal-notice').body
  assert.ok(
    body.includes(
      'HITLy® is a registered trade mark of Metaspan Ltd in the United Kingdom (UK00004435292). Other names and logos belong to their owners.',
    ),
    'legal-notice must carry the exact registered-trade-mark sentence',
  )
  // The Trade marks section must no longer describe the mark as an application.
  const section = body.split(/^## /m).find((s: string) => s.startsWith('Trade marks')) ?? ''
  assert.ok(section.length > 0, 'Trade marks section exists')
  assert.ok(!/\bapplication\b/i.test(section), 'Trade marks section must not mention "application"')
})

test('no bracket placeholder of any kind can ship, including [VERSION] and [EFFECTIVE DATE]', () => {
  // With no publish-time env set, the frontmatter placeholders must parse to
  // null so the renderer omits the lines instead of printing raw brackets.
  delete process.env.LEGAL_VERSION
  delete process.env.LEGAL_EFFECTIVE_DATE
  for (const file of FILES) {
    const doc = loadLegalDoc(file)
    assert.equal(doc.version, null, `${file}: [VERSION] must not render when LEGAL_VERSION is unset`)
    assert.equal(doc.effective, null, `${file}: [EFFECTIVE DATE] must not render when LEGAL_EFFECTIVE_DATE is unset`)
    const rendered = renderedSurface(doc)
    // r9.7 left NO open placeholders: any /\[[A-Z][A-Z0-9 ]+\]/ in what a
    // page renders is a regression (this kills re-inserting, e.g.,
    // [ICO REGISTRATION NUMBER]).
    const hit = /\[[A-Z][A-Z0-9 ]+\]/.exec(rendered)
    assert.ok(!hit, `${file}: rendered output must contain no bracket placeholder (found ${hit?.[0]})`)
    assert.ok(!rendered.includes('[VERSION]'), `${file}: rendered output must never contain [VERSION]`)
    assert.ok(!rendered.includes('[EFFECTIVE DATE]'), `${file}: rendered output must never contain [EFFECTIVE DATE]`)
  }
  // Standalone placeholder lines (e.g. "Last updated: [EFFECTIVE DATE]")
  // are authoring markers and must be stripped, not published.
  assert.ok(
    !loadLegalDoc('subprocessors').body.includes('Last updated: ['),
    'subprocessors: standalone placeholder line stripped',
  )
})

test('VERSION and EFFECTIVE DATE are publish-time values from LEGAL_VERSION / LEGAL_EFFECTIVE_DATE', () => {
  try {
    process.env.LEGAL_VERSION = 'r9.6'
    process.env.LEGAL_EFFECTIVE_DATE = '19 November 2026'
    for (const file of FILES) {
      const doc = loadLegalDoc(file)
      assert.equal(doc.version, 'r9.6', `${file}: version comes from LEGAL_VERSION`)
      assert.equal(doc.effective, '19 November 2026', `${file}: effective comes from LEGAL_EFFECTIVE_DATE`)
    }
    // An env value that is itself an unfilled bracket is treated as unset.
    process.env.LEGAL_VERSION = '[VERSION]'
    assert.equal(loadLegalDoc('terms').version, null, 'a bracket env value never renders')
  } finally {
    delete process.env.LEGAL_VERSION
    delete process.env.LEGAL_EFFECTIVE_DATE
  }
})

test('published completed-retention figures are pinned to COMPLETED_RETENTION_DAYS / PRICING_LIMITS', () => {
  // Text and code must not drift (Test MUST-2): the figures published in the
  // privacy retention table and DPA Annex 1 are asserted against the single
  // source of truth in @hitly/core, not hard-coded numbers.
  const expected = {
    solo: COMPLETED_RETENTION_DAYS.solo,
    pro: COMPLETED_RETENTION_DAYS.pro,
    team: COMPLETED_RETENTION_DAYS.team,
    enterprise: COMPLETED_RETENTION_DAYS.enterprise,
  }
  for (const plan of ['solo', 'pro', 'team', 'enterprise'] as const) {
    assert.equal(
      PRICING_LIMITS[plan].retentionDays,
      expected[plan],
      `PRICING_LIMITS.${plan}.retentionDays must equal COMPLETED_RETENTION_DAYS.${plan}`,
    )
  }
  const pattern =
    /Solo (\d+) days, Pro (\d+) days, Team (\d+) days, Enterprise ([\d,]+) days/g
  const expectedLine = `Solo ${expected.solo} days, Pro ${expected.pro} days, Team ${expected.team} days, Enterprise ${expected.enterprise.toLocaleString('en-US')} days`

  const privacy = loadLegalDoc('privacy').body
  const dpa = loadLegalDoc('dpa').body

  const privacyHits = [...privacy.matchAll(pattern)]
  assert.equal(privacyHits.length, 1, 'privacy retention table carries one completed-items figure line')
  assert.equal(privacyHits[0][0], expectedLine, 'privacy completed-item retention must equal COMPLETED_RETENTION_DAYS')

  const dpaHits = [...dpa.matchAll(pattern)]
  assert.equal(dpaHits.length, 1, 'DPA Annex 1 carries one completed-items figure line')
  assert.equal(dpaHits[0][0], expectedLine, 'DPA completed-item retention must equal COMPLETED_RETENTION_DAYS')
})

test('heading anchors match GitHub slugs so /terms#6-billing-terms resolves', () => {
  const slugger = headingSlugger()
  assert.equal(slugger.slug('6. Billing Terms'), '6-billing-terms')
  // Duplicate headings get GitHub's -1 suffix (per-document instance).
  const dup = headingSlugger()
  dup.slug('Contact')
  assert.equal(dup.slug('Contact'), 'contact-1')
})

test('MARKETING_ROUTES and the sitemap include all seven legal routes', () => {
  for (const path of LEGAL_PAGE_PATHS) {
    assert.ok((MARKETING_ROUTES as readonly string[]).includes(path), `MARKETING_ROUTES: ${path}`)
  }
  const urls = new Set(buildSitemap().map((entry: { url: string }) => entry.url))
  for (const path of LEGAL_PAGE_PATHS) {
    assert.ok(urls.has(absoluteUrl(path)), `sitemap: ${path}`)
  }
  // /terms/billing is now a redirect: it must leave the sitemap.
  assert.ok(!urls.has(absoluteUrl('/terms/billing')), 'redirect target stays out of the sitemap')
})

test('robots.txt does not disallow any legal route', () => {
  const robots = buildRobots()
  const rule = Array.isArray(robots.rules) ? robots.rules[0] : robots.rules
  const disallow = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow ?? '']
  for (const path of LEGAL_PAGE_PATHS) {
    assert.ok(!disallow.includes(path), `robots must allow ${path}`)
  }
})

test('the terms/billing redirect is a 30x to the billing anchor on /terms', async () => {
  const entry = WEB_REDIRECTS.find((r: { source: string }) => r.source === '/terms/billing')
  assert.ok(entry, 'redirect for /terms/billing must exist')
  assert.equal(entry.destination, '/terms#6-billing-terms')
  assert.equal(entry.permanent, false, 'must be a temporary 30x, not a permanent 308')
})

test('/cloud permanently redirects to the HITLy™ Cloud app', async () => {
  const entry = WEB_REDIRECTS.find((r: { source: string }) => r.source === '/cloud')
  assert.ok(entry, 'redirect for /cloud must exist')
  assert.equal(entry.destination, 'https://cloud.hitly.net')
  assert.equal(entry.permanent, true, 'the placeholder is gone; this is a permanent 308')
})

test('/legal/privacy and /legal/terms forward to the current pages (#269 interim)', () => {
  // Cloud links point at the canonical /legal/<page> URLs (issue #269);
  // until #268 moves the pages under /legal, these temporary redirects keep
  // them live. They must NOT be permanent: #268 replaces them with real pages.
  for (const [source, destination] of [
    ['/legal/privacy', '/privacy'],
    ['/legal/terms', '/terms'],
  ] as const) {
    const entry = WEB_REDIRECTS.find((r: { source: string }) => r.source === source)
    assert.ok(entry, `redirect for ${source} must exist`)
    assert.equal(entry.destination, destination, `${source} destination`)
    assert.equal(entry.permanent, false, `${source} must be a temporary 30x until #268 ships`)
  }
})

test('the docs sidebar carries a direct Legal link to /legal (issue #269)', () => {
  const legal = getNavTree().children.find(
    (node) => node.type === 'page' && node.name === 'Legal',
  )
  assert.ok(legal, 'docs nav tree must carry a Legal link')
  assert.equal(legal.type, 'page')
  assert.equal(legal.url, '/legal', 'Legal points at the canonical legal notice/hub route')
})

test('footer copy matches the Legal-approved legal notice line', () => {
  const body = loadLegalDoc('legal-notice').body
  const quote = body
    .split('\n')
    .find((line: string) => line.trim().startsWith('> ©'))
  assert.ok(quote, 'legal notice must carry the footer quote line')
  // The quote is "© ... Corby NN18 9EZ. · Terms · Privacy · ..."
  assert.equal(LEGAL_FOOTER_COPY, quote.trim().slice(2).split(' · ')[0])
  for (const label of ['Terms', 'Privacy', 'AUP', 'DPA', 'Subprocessors', 'Account deletion', 'Legal notice']) {
    assert.ok(quote.includes(`· ${label} `) || quote.endsWith(label), `footer quote must name ${label}`)
  }
  assert.ok(quote.includes(SUPPORT_EMAIL), 'footer quote must carry the support address')
})

// --- Issue #333 Part A (r9.10): individuals and consumers, users aged 13+ -----
// These pins are the Legal-approved clause texts, pasted byte-for-byte from the
// issue. If one fails, the wording drifted from what Legal approved — fix the
// markdown back to the approved text; do not "fix" the pin.

const PRIVACY_PART_A_CLAUSES = [
    "HITLy™ is for businesses and individuals. Anyone aged 13 or over can create an account. Paid plans need an account owner who is 18 or over. Users under 18 get extra protections, explained in section 12. HITLy is not directed at children under 13.",
    "Contract (Art. 6(1)(b)) for users aged 18 or over. For users aged 13 to 17, legitimate interests (Art. 6(1)(f)) in providing the service they asked for, whether they signed up themselves or were added by an organisation, with extra care for young people. We do not rely on a contract with a user aged 13 to 17 as the sole basis, because a minor's contract may not be enforceable against them.",
    "## 12. Young people and children",
    "**Minimum age.** You must be at least 13 to have a HITLy™ account or to use HITLy. HITLy is not directed at children under 13. We do not knowingly collect their personal data, and we delete it if we learn that we have.",
    "**Individuals and organisations.** Anyone aged 13 or over can create an account and use a free plan, on their own. A paid plan needs an account owner who is 18 or over, for example a parent or guardian. If your account is part of an organisation's workspace, the organisation's owners and admins decide who gets access and who may approve requests. The organisation is responsible for that, including for the legal effect of approvals and tasks given to anyone under the age of legal capacity where they live. If you use HITLy on your own, you are responsible for your own approvals. We do not check anyone's age, capacity or authority. See our Terms of Service, section 1.",
    "**What we do for young people.** For users under 18 we apply the same careful approach as for everyone, and we take extra care. We collect only the data needed to run the account. We do not show advertising, we do not sell personal data, we do not build behavioural profiles, and we do not use your data to train AI models. We use no social or public profile features, and no tools designed to keep you using HITLy for longer. Our notifications only tell you that a decision is needed or that something happened on your account. Our analytics are cookieless and aggregate.",
    "**Your rights.** If you are under 18, you can use your rights (section 9) yourself. Email support@hitly.net with \"Privacy\" in the subject line and we will explain things in plain language. You can delete your account yourself (https://hitly.net/account-deletion).",
    "**Report a child.** If you think a person under 13 has a HITLy account, or that we hold a child's personal data, tell us at support@hitly.net with \"Privacy\" in the subject line, and give the account email address if you know it. We will check, suspend the account, and delete the account and the child's personal data without undue delay, unless the law requires us to keep something. If a child's data is in an organisation's workspace, we will tell the organisation, because it is the controller of that content.",
  ]

const TERMS_PART_A_CLAUSES = [
    "These Terms are a contract between **Metaspan Ltd**, trading as HITLy™ (company number 13641200, registered in England and Wales, registered office 3 Saxon Way West, Corby NN18 9EZ) (\"Metaspan\", \"we\", \"us\"), and the business, organisation or individual that uses HITLy Cloud (\"Customer\", \"you\").",
    "By creating an account, or by clicking to accept, you agree to these Terms. If you accept on behalf of a business or organisation, you confirm that you have authority to bind it. If you are a consumer, section 14 also applies.",
    "## 1. Who can use HITLy",
    "1.1 HITLy Cloud is for businesses, organisations and individuals, including consumers. Anyone aged 13 or over may create an account, as set out below.",
    "1.2 **Minimum age.** You must be at least 13 to create an account or use the Service. HITLy is not directed at children under 13, and we delete any account that we learn belongs to a child under that age.",
    "1.3 **Account Owner and paid plans.** The person who creates an account and accepts these Terms for it is the \"Account Owner\". Anyone aged 13 or over may be the Account Owner of a free plan. The Account Owner of any paid plan, and anyone who enters into a paid subscription for the Service, must be at least 18 years old. If the Account Owner acts for a business or organisation, they must be authorised to bind it.",
    "1.5 **If you use HITLy as an individual.** If you use HITLy on your own, and not as part of a business or organisation, you are responsible for your own approvals and decisions. If you are under 18, an adult account owner is needed for any paid plan (see 1.3). If you are a consumer, section 14 also applies.",
    "1.6 **No checks, and what we record.** We do not check the age, identity, capacity or authority of our customers or their users. We record each approval, rejection and answer as an instruction given through the account. We are not responsible for whether any decision is valid, binding or enforceable as between you and anyone else. Section 4.2 applies.",
    "1.7 You are responsible for your users. That includes their compliance with these Terms and the security of their credentials, API keys and devices.",
    "- not submitting special category data, criminal offence data, or the personal data of children, unless we have agreed to it in writing. This does not apply to the account and decision data of users who are 13 or over and are allowed to use the Service under section 1.2, which may be submitted.",
    "If you are a consumer, you also have the cancellation rights in section 14.",
    "If you are a consumer, section 14.7 applies instead where it gives you the right to use other courts.",
    "7.5 Sections 3, 4, 8 to 14, and any accrued payment obligations, survive termination.",
    "## 14. Consumers in the UK",
    "14.1 **Who is a consumer.** You are a consumer if you are an individual and you use HITLy wholly or mainly for purposes outside your trade, business, craft or profession. If this section conflicts with another part of these Terms, this section wins for consumers.",
    "14.2 **Your 14-day right to cancel a paid plan.** If you are a consumer and you buy a paid plan online, you can cancel it within 14 days without giving a reason, under the Consumer Contracts (Information, Cancellation and Additional Charges) Regulations 2013. The 14 days run from the day after the day you enter into the contract. You do not have this right for a free plan, because there is no payment.",
    "14.3 **Starting the service during the 14 days.** We will start your paid plan straight away only if you expressly ask us to. At checkout we will ask you to confirm that you want the service to start now, and to acknowledge that, if you cancel after it has started, you will have to pay a proportionate amount for the service supplied up to the time you tell us you are cancelling. If you cancel after the service has started at your request, we will refund what you paid, less that proportionate amount. If we did not give you the information about your right to cancel that the law requires, or we started the service without your express request, you do not have to pay anything for the service supplied in the cancellation period.",
    "14.4 **If the service is fully performed within the 14 days.** You lose the right to cancel only if the service has been fully performed, it began after your express request, and you acknowledged that you would lose the right once it was fully performed. A monthly paid plan that continues is not fully performed during the 14 days.",
    "14.5 **How to cancel, and refunds.** To cancel, email support@hitly.net with \"Cancel\" in the subject line, use the cancellation option in the app if one is available, or use the model cancellation form in Part B of Schedule 3 to the Consumer Contracts Regulations 2013. You can use any clear statement. We will refund you within 14 days of the day we are told you are cancelling, using the same payment method you used to pay, unless you agree otherwise. We will not charge a fee for the refund.",
    "14.6 **Your statutory rights, and limits on our liability.** Nothing in these Terms affects your statutory rights as a consumer under the Consumer Rights Act 2015. We must provide the Service with reasonable care and skill, and information we give you about the Service that you rely on is binding on us, as that Act provides. We cannot exclude or limit these rights. Nothing in these Terms limits our liability for death or personal injury caused by negligence, for fraud or fraudulent misrepresentation, or for anything else that cannot lawfully be limited. The liability caps in section 11, the \"as is\" statement in section 10.2 and the indemnity in section 12 apply to consumers only to the extent the law allows. Terms in these Terms must be fair and transparent. If a term is unfair under the Consumer Rights Act 2015, it does not bind you.",
    "14.7 **Courts.** If you are a consumer, you may bring proceedings against us in the courts of the part of the United Kingdom where you live, and we may bring proceedings against you only in those courts.",
    "14.8 **Renewals.** Paid plans renew automatically each month until cancelled (see 6.6). You can cancel a renewal at any time before it happens, in the app or by emailing support@hitly.net. Cancellation stops the next renewal. Access continues until the end of the period you have paid for, and you are not charged again.",
  ]

const AUP_PART_A_CLAUSES = [
    "4. Submit special category data (such as health, biometric or genetic data, or data about racial or ethnic origin, religion, sexual orientation, political opinions or trade union membership), criminal offence data, or the personal data of children, unless Metaspan has agreed to it in writing. This does not apply to the account and decision data of users who are 13 or over and are allowed to use the Service under section 1.2 of the Terms.",
  ]

test('privacy notice ships the Part A clauses exactly (issue #333)', () => {
  const body = loadLegalDoc('privacy').body
  for (const clause of PRIVACY_PART_A_CLAUSES) {
    assert.ok(body.includes(clause), `privacy: approved clause missing: ${clause.slice(0, 70)}...`)
  }
})

test('terms ship the Part A clauses exactly, including new section 14 (issue #333)', () => {
  const body = loadLegalDoc('terms').body
  for (const clause of TERMS_PART_A_CLAUSES) {
    assert.ok(body.includes(clause), `terms: approved clause missing: ${clause.slice(0, 70)}...`)
  }
  // Section 1 keeps the gap: 1.4 arrives with Part B (#334); nothing may
  // renumber the clauses or fill the gap early.
  assert.ok(!/^1\.4\b/m.test(body), 'terms: 1.4 is reserved for #334 and must not exist yet')
})

test('AUP ships the Part A children-data carve-out exactly (issue #333)', () => {
  const body = loadLegalDoc('aup').body
  for (const clause of AUP_PART_A_CLAUSES) {
    assert.ok(body.includes(clause), `aup: approved clause missing: ${clause.slice(0, 70)}...`)
  }
})

test('the superseded business-only and 18+ eligibility wording is gone (#333)', () => {
  const privacy = readFileSync(join(CONTENT_DIR, 'privacy.md'), 'utf8')
  const terms = readFileSync(join(CONTENT_DIR, 'terms.md'), 'utf8')
  const gone: Array<[string, string]> = [
    ['privacy.md', 'It is not for consumers, and it is not for anyone under 18.'],
    ['privacy.md', 'business-to-business'],
    ['privacy.md', 'HITLy is for business users aged 18 or over.'],
    ['privacy.md', '## 12. Children'],
    ['terms.md', 'Business use only'],
    ['terms.md', 'It is not offered to consumers.'],
    ['terms.md', 'Every user must be at least 18 years old.'],
    ['terms.md', 'accepting on behalf of a business and that you have authority to bind it'],
    ['terms.md', 'Because HITLy is a business service, there is no statutory 14-day consumer cancellation right.'],
    ['terms.md', 'the business or organisation that uses HITLy Cloud'],
  ]
  for (const [where, phrase] of gone) {
    const text = where === 'privacy.md' ? privacy : terms
    assert.ok(!text.includes(phrase), `${where} must no longer contain "${phrase.slice(0, 60)}..."`)
  }
})

test('per-document LEGAL_<DOC>_VERSION / _EFFECTIVE_DATE override the global publish-time values (#333)', () => {
  const PER_DOC = [
    'LEGAL_PRIVACY_VERSION', 'LEGAL_PRIVACY_EFFECTIVE_DATE',
    'LEGAL_TERMS_VERSION', 'LEGAL_AUP_EFFECTIVE_DATE', 'LEGAL_ACCOUNT_DELETION_VERSION',
  ]
  try {
    process.env.LEGAL_VERSION = 'r9.10'
    process.env.LEGAL_EFFECTIVE_DATE = '8 December 2026'
    // Per-document values win over the global pair.
    process.env.LEGAL_PRIVACY_VERSION = 'r9.11'
    process.env.LEGAL_PRIVACY_EFFECTIVE_DATE = '1 January 2027'
    const privacy = loadLegalDoc('privacy')
    assert.equal(privacy.version, 'r9.11', 'privacy version comes from LEGAL_PRIVACY_VERSION')
    assert.equal(privacy.effective, '1 January 2027', 'privacy effective comes from LEGAL_PRIVACY_EFFECTIVE_DATE')
    // Documents without an override still take the global pair.
    const terms = loadLegalDoc('terms')
    assert.equal(terms.version, 'r9.10', 'terms still take LEGAL_VERSION')
    assert.equal(terms.effective, '8 December 2026', 'terms still take LEGAL_EFFECTIVE_DATE')
    // An unset per-document variable falls back to the global one.
    delete process.env.LEGAL_PRIVACY_VERSION
    assert.equal(loadLegalDoc('privacy').version, 'r9.10', 'unset per-doc falls back to global')
    // A per-document value that is itself an unfilled bracket counts as unset.
    process.env.LEGAL_TERMS_VERSION = '[VERSION]'
    assert.equal(loadLegalDoc('terms').version, 'r9.10', 'a bracket per-doc value falls back, never renders')
    // Hyphenated file names map to underscored variable names.
    process.env.LEGAL_ACCOUNT_DELETION_VERSION = 'r1.2'
    assert.equal(loadLegalDoc('account-deletion').version, 'r1.2', 'account-deletion.md reads LEGAL_ACCOUNT_DELETION_VERSION')
    // With no global pair, a per-document value alone still works; others render nothing.
    delete process.env.LEGAL_VERSION
    delete process.env.LEGAL_EFFECTIVE_DATE
    process.env.LEGAL_AUP_EFFECTIVE_DATE = '2 December 2026'
    assert.equal(loadLegalDoc('aup').effective, '2 December 2026', 'per-doc works without the global pair')
    assert.equal(loadLegalDoc('terms').effective, null, 'no global, no override: nothing renders')
  } finally {
    for (const name of ['LEGAL_VERSION', 'LEGAL_EFFECTIVE_DATE', ...PER_DOC]) delete process.env[name]
  }
})
