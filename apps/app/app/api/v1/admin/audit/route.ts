import { NextRequest } from 'next/server'
import { handleAuditList } from '@hitly/cloud/admin/routes'
import { adminContext } from '@/lib/admin-context'

/** Activity log (GET /api/v1/admin/audit). The slot decides who may read it. */
export async function GET(request: NextRequest) {
  return handleAuditList(request, await adminContext())
}
