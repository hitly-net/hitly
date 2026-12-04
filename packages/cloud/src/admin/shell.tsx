import type { ReactNode } from 'react'
import type { AdminContext } from './guard'

/**
 * The shell the staff area renders inside. The open-source edition has no
 * staff area, so it contributes no navigation and no chrome: whatever a page
 * renders is rendered as-is, and the OSS pages render nothing at all.
 */
export type AdminLayoutProps = {
  ctx: AdminContext
  children: ReactNode
}

export function AdminLayout({ children }: AdminLayoutProps) {
  return <>{children}</>
}
