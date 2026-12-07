import Link from 'next/link'
import { HeroChat } from './hero-chat'
import { CLOUD_URL } from '@/lib/cloud'

/**
 * Homepage hero: the live chat demo, the HITLy™ Cloud entry points, and a
 * real screenshot of the product inbox (issue #266 — the home page must
 * show what HITLy actually looks like, not only a chat mock).
 * Self-serve signup replaced the old waitlist form.
 */
export function HomeHero() {
  return (
    <section className="mx-auto grid max-w-6xl items-start gap-16 px-6 py-8 lg:grid-cols-2 lg:py-10">
      <div>
        <h1 className="sr-only">Pause the agent. Review the action. Resume the run.</h1>
        <div className="mt-6">
          <HeroChat />
        </div>
        <div className="mt-6 max-w-lg space-y-1 text-sm text-zinc-500">
          <p>
            Local — open source is available on{' '}
            <a
              href="https://github.com/hitly-net/hitly"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2 hover:text-zinc-800 dark:hover:text-zinc-300"
            >
              GitHub
            </a>
            .
          </p>
        </div>
      </div>
      <div className="rounded-xl border border-zinc-200 p-6 dark:border-zinc-800">
        <p className="text-sm font-medium">Start with HITLy™ Cloud</p>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          Hosted approval inbox for agent work. Create an account and wire your
          first origin in minutes.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Link
            href={`${CLOUD_URL}/signup`}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
          >
            Create an account
          </Link>
          <Link
            href={`${CLOUD_URL}/login`}
            className="rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
          >
            Log in
          </Link>
        </div>
      </div>
      <figure className="col-span-full mt-4 flex flex-col gap-3">
        <img
          src="/marketing/product-inbox.png"
          alt="The HITLy approval inbox listing agent work items from two projects, with pending and decided status badges"
          width={2560}
          height={1600}
          className="w-full rounded-xl border border-zinc-200 shadow-sm dark:border-zinc-800"
        />
        <figcaption className="text-sm text-zinc-500">
          The HITLy inbox: agent actions pause here until a human decides.
        </figcaption>
      </figure>
    </section>
  )
}
