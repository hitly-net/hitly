import Link from 'next/link'

const TABS = [
  { href: '', label: 'Items' },
  { href: '/config', label: 'Config' },
  { href: '/callbacks', label: 'Callbacks' },
  { href: '/people', label: 'People' },
  // Rules and Channels are marked Planned (issue #234): the tab stays
  // navigable so the page can explain what does and does not work yet.
  { href: '/rules', label: 'Rules', planned: true },
  { href: '/channels', label: 'Channels', planned: true },
  { href: '/logs', label: 'Logs' },
] as const

export function ProjectTabs({ projectId, current }: { projectId: string; current: (typeof TABS)[number]['label'] }) {
  return (
    <nav className="mt-4 flex gap-4 border-b border-zinc-200 text-sm dark:border-zinc-800">
      {TABS.map((tab) => {
        const href = `/projects/${projectId}${tab.href}`
        const active = tab.label === current
        return (
          <Link
            key={tab.label}
            href={href}
            className={
              active
                ? 'border-b-2 border-zinc-900 pb-2 font-medium dark:border-zinc-100'
                : 'pb-2 text-zinc-500 hover:text-zinc-900'
            }
          >
            {tab.label}
            {'planned' in tab && tab.planned ? (
              <span className="ml-1.5 rounded-full border border-zinc-300 px-1.5 py-0.5 align-middle text-[10px] uppercase tracking-wide text-zinc-500 dark:border-zinc-700">
                Planned
              </span>
            ) : null}
          </Link>
        )
      })}
    </nav>
  )
}
