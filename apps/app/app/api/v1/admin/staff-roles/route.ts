import { NextRequest, NextResponse } from 'next/server'
import { handleStaffGrant, handleStaffList } from '@hitly/cloud/admin/routes'
import { adminContext } from '@/lib/admin-context'
import { isJsonContentType, isSameOrigin } from '../../../session/sign-out/route'

/**
 * Staff-role list and grant (GET / POST /api/v1/admin/staff-roles).
 *
 * Whether this endpoint exists at all, and who may use it, is the slot's
 * decision. Mutating requests carry the same request policy as sign-out, so a
 * foreign page cannot spend the operator's session on them.
 */
export async function GET() {
  return handleStaffList(await adminContext())
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request.headers.get('origin'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return NextResponse.json({ error: 'unsupported_media_type' }, { status: 415 })
  }
  return handleStaffGrant(request, await adminContext())
}
