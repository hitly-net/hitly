import type { Metadata } from 'next'
import Link from 'next/link'
import { SiteFooter, SiteHeader } from '@/components/marketing/site-chrome'
import { SUPPORT_EMAIL } from '@/lib/legal'
import { marketingMeta } from '@/lib/site'

/**
 * Public support page (issue #318). Required by the ChatGPT app directory
 * and the Claude connectors directory, which ask for a support web page
 * rather than a bare email. The support desk (Zammad) help-centre link also
 * points here, so keep the leaf discoverable and the copy public-safe:
 * no internal hostnames, no RFC1918 addresses, no status self-labels.
 */

const SUPPORT_DESK_URL = 'https://support.hitly.net/'
const CHANGELOG_URL = 'https://github.com/hitly-net/hitly/blob/main/CHANGELOG.md'
const RELEASES_URL = 'https://github.com/hitly-net/hitly/releases'

const linkClass = 'underline hover:text-zinc-900 dark:hover:text-zinc-50'

export const metadata: Metadata = {
  ...marketingMeta({
    title: 'Support',
    description:
      'How to get help with HITLy™: email support@hitly.net or use the support desk, what to include when reporting an integration or MCP connection problem, and where the docs, changelog and releases live.',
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
          <ul className="mt-3 list-disc space-y-2 pl-5 leading-7 text-zinc-600 dark:text-zinc-400">
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">Email</strong> — write to{' '}
              <a href={`mailto:${SUPPORT_EMAIL}`} className={linkClass}>
                {SUPPORT_EMAIL}
              </a>
              . Questions about Cloud, self-hosting, integrations, billing, or account access all
              reach the same team.
            </li>
            <li>
              <strong className="text-zinc-900 dark:text-zinc-50">Support desk</strong> — open a
              ticket in the <a href={SUPPORT_DESK_URL} className={linkClass}>support desk portal</a>
              . Tickets and email land in the same queue; either route works.
            </li>
          </ul>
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
            other tokens, secrets, or passwords — in a support email or ticket. Redact them before
            you send. We can look up a request by its id without the key.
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
              public status page today. If you suspect an outage, report it to{' '}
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
