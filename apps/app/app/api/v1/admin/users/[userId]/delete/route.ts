import { NextRequest, NextResponse } from 'next/server'
import { handleUserDelete } from '@hitly/cloud/admin/routes'
import { adminContext } from '@/lib/admin-context'
import { userOpsOverrides } from '@/lib/admin-user-ops'
import { isJsonContentType, isSameOrigin } from '../../../../../session/sign-out/route'

/**
 * Delete one account by id (POST /api/v1/admin/users/:userId/delete).
 *
 * The body carries `{ reason, resolve? }`; the slot decides who may, spends
 * the step-up ticket, audits, and runs the exact same deletion transaction
 * the account holder's self-service route uses. 404 in the open-source
 * edition.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ userId: string }> }) {
  if (!isSameOrigin(request.headers.get('origin'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return NextResponse.json({ error: 'unsupported_media_type' }, { status: 415 })
  }
  const { userId } = await context.params
  return handleUserDelete(request, await adminContext(), userOpsOverrides, { userId })
}
