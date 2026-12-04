import { AdminStaff } from '@hitly/cloud/admin/pages/staff'
import { adminContext } from '@/lib/admin-context'

export default async function AdminStaffPage() {
  return <AdminStaff ctx={await adminContext()} />
}
