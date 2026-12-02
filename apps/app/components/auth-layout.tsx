import Link from 'next/link'
import type { ReactNode } from 'react'
import { CloudMark } from '@hitly/cloud/brand'
import { HitlyWordmark } from '@hitly/ui'
import { WEB_URL } from '@/lib/constants'
import { LEGAL_NOTICE_URL, PRIVACY_URL } from '@/lib/legal-links'

export function AuthLayout({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <Link
          href={WEB_URL}
          className="inline-flex items-center gap-1.5 text-lg"
          target="_blank"
          rel="noopener noreferrer"
        >
          <HitlyWordmark className="text-lg" />
          <CloudMark className="h-4 w-4" />
        </Link>
        <h1 className="mt-6 text-2xl font-semibold">{title}</h1>
        <div className="mt-6">{children}</div>
      </div>
      {/* Legal notices one click from every auth page (issue #269). External
          links open in a new tab so a user is never taken away from the
          sign-in / sign-up flow they are engaged in. */}
      <p className="mt-10 flex items-center gap-2 text-xs text-zinc-500">
        <a
          href={LEGAL_NOTICE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-zinc-900 dark:hover:text-zinc-50"
        >
          Legal
        </a>
        <span aria-hidden="true">·</span>
        <a
          href={PRIVACY_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-zinc-900 dark:hover:text-zinc-50"
        >
          Privacy
        </a>
      </p>
    </div>
  )
}
