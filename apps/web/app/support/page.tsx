import type { Metadata } from 'next'
import Link from 'next/link'
import { SiteFooter, SiteHeader } from '@/components/marketing/site-chrome'
import { SUPPORT_EMAIL } from '@/lib/legal'
import { marketingMeta } from '@/lib/site'

/**
 * Public support page (issue #318). Required by the ChatGPT app directory
 * and the Claude connectors directory, which ask for a support web page
 * rather than a bare email. The hosted help desk's knowledge-base link
 * also points here, so keep the leaf discoverable and the copy
 * public-safe: no internal hostnames, no RFC1918 addresses, no status
 * self-labels.
 *
 * Support is split by audience per product decision (issue #318 review):
 * open-source and self-hosted HITLy is supported through GitHub Issues,
 * while HITLy Cloud account and billing questions go to the support email.
 * Do not link the external help-desk host, whose public root is not a
 * working self-service page, and do not link GitHub Discussions (not
 * enabled on the repo).
 */

const CHANGELOG_URL = 'https://github.com/hitly-net/hitly/blob/main/CHANGELOG.md'
const RELEASES_URL = 'https://github.com/hitly-net/hitly/releases'
const GITHUB_ISSUES_URL = 'https://github.com/hitly-net/hitly/issues'

const linkClass = 'underline hover:text-zinc-900 dark:hover:text-zinc-50'

export const metadata: Metadata = {
  ...marketingMeta({
    title: 'Support',
    description: `How to get help with HITLy™: GitHub Issues for open-source and self-hosted HITLy, email ${SUPPORT_EMAIL} for Cloud account and billing, how to report an account belonging to a child, what to include when reporting an integration or MCP connection problem, and where the docs, changelog and releases live.`,
    path: '/support',
  }),
}

export default function SupportPage() {
  return (
    <>
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-10 px-6 py-16">
        <header>
          <h1 className="text-3xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">Support</h1>
          <p className="mt-3 leading-7 text-zinc-600 dark:text-zinc-400">
            How to get help with HITLy™ — hosted Cloud or self-hosted — and how to report a problem
            so we can reproduce it.
          </p>
        </header>

        <section aria-labelledby="how-to-get-help">
          <h2 id="how-to-get-help" className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            How to get help
          </h2>
          <p className="mt-3 leading-7 text-zinc-600 dark:text-zinc-400">
            Use the channel that matches how you run HITLy:
          </p>
          <ul className="mt-3 list-disc space-y-2 pl-5 leading-7 text-zinc-600 dark:text-zinc-400">
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">Open-source and self-hosted HITLy</strong>{' '}
              — ask questions and report bugs on{' '}
              <a href={GITHUB_ISSUES_URL} className={linkClass}>
                GitHub Issues
              </a>
              .
            </li>
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">HITLy Cloud account and billing</strong>{' '}
              — write to{' '}
              <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>
                {SUPPORT_EMAIL}
              </a>
              . Questions about your Cloud account, billing, or a Cloud integration reach the
              team, and we reply by email.
            </li>
          </ul>
        </section>

        <section aria-labelledby="report-a-child">
          <h2 id="report-a-child" className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Report an account belonging to a child
          </h2>
          <p className="mt-3 leading-7 text-zinc-600 dark:text-zinc-400">
            HITLy is for business users aged 18 or over (see{' '}
            <Link href="/privacy#12-children" className={linkClass}>
              section 12 of the privacy notice
            </Link>
            ). If you believe a HITLy account belongs to a child, tell us and we will act on the
            report, up to suspending or deleting the account.
          </p>
          <p className="mt-3 leading-7 text-zinc-600 dark:text-zinc-400">
            Write to{' '}
            <a href={`mailto:${SUPPORT_EMAIL}?subject=Child%20safety`} className={linkClass}>
              {SUPPORT_EMAIL}
            </a>{' '}
            with <strong className="text-zinc-900 dark:text-zinc-50">“Child safety”</strong> in the
            subject line and include:
          </p>
          <ul className="mt-3 list-disc space-y-2 pl-5 leading-7 text-zinc-600 dark:text-zinc-400">
            <li>
              The <strong className="text-zinc-900 dark:text-zinc-50">account id or email</strong>{' '}
              of the account you are reporting, if you know it.
            </li>
            <li>
              Any <strong className="text-zinc-900 dark:text-zinc-50">workspace name or URL</strong>{' '}
              that helps us find it.
            </li>
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">What you have observed</strong> —
              as much detail as you are comfortable sharing.
            </li>
          </ul>
          <p className="mt-3 rounded-md border border-zinc-200 bg-zinc-50 px-4 py-3 leading-7 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
            Reports are read by the HITLy privacy contact. Reports about an account on a self-run
            (open-source) HITLy install should go to that install’s own operator instead — we do
            not administer self-hosted deployments.
          </p>
        </section>

        <section aria-labelledby="reporting-a-problem">
          <h2 id="reporting-a-problem" className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Reporting an integration or MCP connection problem
          </h2>
          <p className="mt-3 leading-7 text-zinc-600 dark:text-zinc-400">
            If a pause never arrives, a resume fails, or a connection to HITLy is refused, include
            as much of the following as you have:
          </p>
          <ul className="mt-3 list-disc space-y-2 pl-5 leading-7 text-zinc-600 dark:text-zinc-400">
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">The client</strong> — which
              origin you are connecting from: Mastra, Hermes, HTTP (n8n Wait, Notion, custom
              callbacks), LangGraph, Temporal, or the MCP server.
            </li>
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">The exact error message</strong>{' '}
              as your client shows it, plus the relevant client and HITLy log lines.
            </li>
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">The approximate time</strong> the
              failure happened, with your timezone.
            </li>
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">The request id</strong> from the
              error response body or headers, or from the HITLy logs, if one was issued.
            </li>
          </ul>
          <p className="mt-3 rounded-md border border-zinc-200 bg-zinc-50 px-4 py-3 leading-7 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
            <strong>Never include API keys</strong> — no <code>hitly_…</code> project keys and no
            other tokens, secrets, or passwords — in a support email or a public GitHub issue.
            Redact them before you post. We can look up a request by its id without the key.
          </p>
        </section>

        <section aria-labelledby="where-things-live">
          <h2 id="where-things-live" className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Where things live
          </h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 leading-7 text-zinc-600 dark:text-zinc-400">
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">Docs</strong> — the{' '}
              <Link href="/docs" className={linkClass}>
                HITLy documentation
              </Link>{' '}
              covers setup, the envelope, every integration, and self-hosting.
            </li>
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">Changelog</strong> —{' '}
              <a href={CHANGELOG_URL} className={linkClass}>
                the changelog
              </a>{' '}
              records every release.
            </li>
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">Releases</strong> — tagged builds
              and installable assets are on{' '}
              <a href={RELEASES_URL} className={linkClass}>
                GitHub Releases
              </a>
              .
            </li>
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">Status</strong> — we do not run a
              public status page today. If you suspect a Cloud outage, report it to{' '}
              <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>
                {SUPPORT_EMAIL}
              </a>{' '}
              and we will confirm and follow up there.
            </li>
          </ul>
        </section>

        <section aria-labelledby="response-times">
          <h2 id="response-times" className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
            Response times
          </h2>
          <p className="mt-3 leading-7 text-zinc-600 dark:text-zinc-400">
            Support is provided on a best-effort basis. We aim to acknowledge most requests within
            1–2 business days, and suspected outages are handled first, but HITLy carries no
            contractual response-time commitment.
          </p>
        </section>
      </main>
      <SiteFooter />
    </>
  )
}
