import { AdminAudit } from '@hitly/cloud/admin/pages/audit'
import { adminContext } from '@/lib/admin-context'

export default async function AdminAuditPage() {
  return <AdminAudit ctx={await adminContext()} />
}
