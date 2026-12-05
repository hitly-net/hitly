import type { ReactNode } from 'react'
import { AdminLayout } from '@hitly/cloud/admin/shell'
import { adminContext } from '@/lib/admin-context'

/**
 * The staff area's shell. Everything it shows — including whether any of it
 * exists at all — is the slot's decision, so nothing here discloses it.
 */
export const metadata = {
  title: 'HITLy',
  robots: { index: false, follow: false },
}

export default async function AdminRootLayout({ children }: { children: ReactNode }) {
  return <AdminLayout ctx={await adminContext()}>{children}</AdminLayout>
}
