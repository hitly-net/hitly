import { NextRequest, NextResponse } from 'next/server'
import { handleUserUnsuspend } from '@hitly/cloud/admin/routes'
import { adminContext } from '@/lib/admin-context'
import { userOpsOverrides } from '@/lib/admin-user-ops'
import { isJsonContentType, isSameOrigin } from '../../../../../session/sign-out/route'

/**
 * Lift a suspension (POST /api/v1/admin/users/:userId/unsuspend).
 *
 * Same request policy as the suspend call; the slot decides who may and
 * audits the lift. 404 in the open-source edition.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ userId: string }> }) {
  if (!isSameOrigin(request.headers.get('origin'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return NextResponse.json({ error: 'unsupported_media_type' }, { status: 415 })
  }
  const { userId } = await context.params
  return handleUserUnsuspend(request, await adminContext(), userOpsOverrides, { userId })
}
