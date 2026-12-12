import { NextResponse } from 'next/server'
import { isTrustedAppOrigin } from './cors'
import { WORKSPACE_HEADER } from './api-session'
import { TierLimitError, tierRefusalBody, TIER_LIMIT_HTTP_STATUS } from './tier-enforcement'
import { VerifiedEmailRequiredError, emailNotVerifiedResponse } from './verified-gate'

// Explicit workspace selections must not silently fall back for writes.
export function workspaceMatches(request: Request, workspaceId: string): boolean {
  const requested = request.headers.get(WORKSPACE_HEADER)?.trim()
  return !requested || requested === workspaceId
}

// JSON-only writes prevent cross-origin HTML form submissions. Reject an
// untrusted browser origin even if the request has a valid cookie session.
// A cookie-authenticated request must carry a same-site Origin (missing is
// 403, like the session routes' isSameOrigin guard). A request authenticated
// by a Bearer session token may omit Origin — it cannot be form-submitted by
// a browser — but `Origin: null` and foreign origins are still refused.
export async function readProvisioningBody(request: Request): Promise<Record<string, unknown> | NextResponse> {
  const origin = request.headers.get('origin')
  const bearerAuthed = /^\s*bearer\s+\S/i.test(request.headers.get('authorization') ?? '')
  if ((origin !== null && !isTrustedAppOrigin(origin)) || (origin === null && !bearerAuthed)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    return NextResponse.json({ error: 'Expected application/json' }, { status: 415 })
  }
  const text = await request.text().catch(() => null)
  if (text === null) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  // An omitted body simply means "no optional fields".
  if (!text.trim()) return {}
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  return body as Record<string, unknown>
}

// Name columns are varchar(255) and Postgres rejects NUL bytes in any text;
// both would otherwise surface as a 500 from the driver, so the route answers 400.
export function isUnacceptableProvisionedName(value: string): boolean {
  return value.includes('\u0000') || value.trim().length > 255
}

export function containsNulByte(value: string): boolean {
  return value.includes('\u0000')
}

export function provisioningError(error: unknown): NextResponse {
  if (error instanceof VerifiedEmailRequiredError) return emailNotVerifiedResponse()
  if (error instanceof TierLimitError) {
    return NextResponse.json(tierRefusalBody(error.refusal), { status: TIER_LIMIT_HTTP_STATUS })
  }
  throw error
}
