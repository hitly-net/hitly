import { NextRequest, NextResponse } from 'next/server'
import { handleStaffRevoke } from '@hitly/cloud/admin/routes'
import { adminContext } from '@/lib/admin-context'
import { isSameOrigin } from '../../../../session/sign-out/route'

/**
 * Revoke one staff role (DELETE /api/v1/admin/staff-roles/:userId).
 *
 * Same-origin like every mutation here, but no JSON content type is required:
 * the target is the path parameter and the step-up ticket arrives as a header,
 * so a bodyless DELETE is the normal shape for this call. The slot decides who
 * may, and rejects a body it cannot understand.
 */
export async function DELETE(request: NextRequest, context: { params: Promise<{ userId: string }> }) {
  if (!isSameOrigin(request.headers.get('origin'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  const { userId } = await context.params
  return handleStaffRevoke(request, await adminContext(), { userId })
}
