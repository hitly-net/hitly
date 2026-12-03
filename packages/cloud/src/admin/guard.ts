import { NextResponse } from 'next/server'
import { notFound } from 'next/navigation'

/**
 * Shared types for the hosted staff area, plus the OSS-edition answers.
 *
 * The open-source edition has no staff area at all: every page answers
 * `notFound()` and every API answers 404, so the routes are indistinguishable
 * from a path that does not exist. All decisions live in the hosted
 * implementation of these slots.
 */

/** The signed-in user a route wrapper hands to a slot. */
export type AdminActor = {
  id: string
  email: string
  name: string | null
}

/**
 * What a thin route wrapper passes to a slot: the caller's identity when one
 * is present, with no role of any kind in it. Roles are resolved server-side
 * by the slot, never by the wrapper.
 */
export type AdminContext = {
  user: AdminActor | null
}

/** API answer for an edition that does not have this surface. */
export function adminUnavailable(): NextResponse {
  return NextResponse.json({ error: 'not_found' }, { status: 404 })
}

/** Page answer for an edition that does not have this surface. */
export function adminNotFound(): never {
  notFound()
}
