import { AdminOverview } from '@hitly/cloud/admin/pages/overview'
import { adminContext } from '@/lib/admin-context'

export default async function AdminPage() {
  return <AdminOverview ctx={await adminContext()} />
}
