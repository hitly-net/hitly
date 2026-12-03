import { NextRequest, NextResponse } from 'next/server'
import { handleStaffRevoke } from '@hitly/cloud/admin/routes'
import { adminContext } from '@/lib/admin-context'
import { isJsonContentType, isSameOrigin } from '../../../../session/sign-out/route'

/**
 * Revoke one staff role (DELETE /api/v1/admin/staff-roles/:userId).
 * Same request policy as the grant endpoint; the slot decides who may.
 */
export async function DELETE(request: NextRequest, context: { params: Promise<{ userId: string }> }) {
  if (!isSameOrigin(request.headers.get('origin'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return NextResponse.json({ error: 'unsupported_media_type' }, { status: 415 })
  }
  const { userId } = await context.params
  return handleStaffRevoke(request, await adminContext(), { userId })
}
