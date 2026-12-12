import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Fragment } from 'react'
import { adminNotFound, adminUnavailable } from './guard'
import {
  handleAdminReauth,
  handleAuditList,
  handleStaffGrant,
  handleStaffList,
  handleStaffRevoke,
  handleUserDelete,
  handleUserSuspend,
  handleUserUnsuspend,
} from './routes'
import { AdminLayout } from './shell'
import { AdminOverview } from './pages/overview'
import { AdminStaff } from './pages/staff'
import { AdminAudit } from './pages/audit'
import type { AdminContext } from './guard'

/**
 * The open-source edition has no staff area. These slots are the contract the
 * hosted edition implements; here they must be indistinguishable from routes
 * that do not exist at all: APIs answer 404, pages answer notFound(), and the
 * layout contributes no chrome that would say otherwise.
 */

const NO_CALLER: AdminContext = { user: null }
const SOME_CALLER: AdminContext = { user: { id: 'user_1', email: 'someone@example.com', name: 'Someone' } }

function request(method: string): Request {
  return new Request('http://localhost:3001/api/v1/admin/x', { method, body: method === 'GET' ? undefined : '{}' })
}

describe('admin slots in the open-source edition', () => {
  it('answers every API with 404 not_found, caller or no caller', async () => {
    const cases: Array<[string, () => Response | Promise<Response>]> = [
      ['staff list', () => handleStaffList(NO_CALLER)],
      ['staff list (signed in)', () => handleStaffList(SOME_CALLER)],
      ['staff grant', () => handleStaffGrant(request('POST'), NO_CALLER)],
      ['staff grant (signed in)', () => handleStaffGrant(request('POST'), SOME_CALLER)],
      ['staff revoke', () => handleStaffRevoke(request('DELETE'), NO_CALLER, { userId: 'user_2' })],
      ['staff revoke (signed in)', () => handleStaffRevoke(request('DELETE'), SOME_CALLER, { userId: 'user_2' })],
      ['audit list', () => handleAuditList(request('GET'), NO_CALLER)],
      ['audit list (signed in)', () => handleAuditList(request('GET'), SOME_CALLER)],
      ['reauth', () => handleAdminReauth(request('POST'), NO_CALLER)],
      ['reauth (signed in)', () => handleAdminReauth(request('POST'), SOME_CALLER)],
      ['user suspend', () => handleUserSuspend(request('POST'), NO_CALLER, undefined, { userId: 'user_2' })],
      ['user suspend (signed in)', () => handleUserSuspend(request('POST'), SOME_CALLER, undefined, { userId: 'user_2' })],
      ['user unsuspend', () => handleUserUnsuspend(request('POST'), NO_CALLER, undefined, { userId: 'user_2' })],
      ['user unsuspend (signed in)', () => handleUserUnsuspend(request('POST'), SOME_CALLER, undefined, { userId: 'user_2' })],
      ['user delete', () => handleUserDelete(request('POST'), NO_CALLER, undefined, { userId: 'user_2' })],
      ['user delete (signed in)', () => handleUserDelete(request('POST'), SOME_CALLER, undefined, { userId: 'user_2' })],
    ]
    for (const [name, run] of cases) {
      const response = await run()
      assert.equal(response.status, 404, `${name} must be 404`)
      assert.deepEqual(await response.json(), { error: 'not_found' }, `${name} body`)
    }
    const direct = adminUnavailable()
    assert.equal(direct.status, 404)
    assert.deepEqual(await direct.json(), { error: 'not_found' })
  })

  it('answers every page with the same notFound() as an unknown path', () => {
    for (const [name, render] of [
      ['overview', () => AdminOverview({ ctx: NO_CALLER })],
      ['overview (signed in)', () => AdminOverview({ ctx: SOME_CALLER })],
      ['staff', () => AdminStaff({ ctx: NO_CALLER })],
      ['staff (signed in)', () => AdminStaff({ ctx: SOME_CALLER })],
      ['audit', () => AdminAudit({ ctx: NO_CALLER })],
      ['audit (signed in)', () => AdminAudit({ ctx: SOME_CALLER })],
      ['guard helper', () => adminNotFound()],
    ] as Array<[string, () => unknown]>) {
      assert.throws(
        render,
        (error: unknown) => {
          const detail = `${(error as { digest?: string }).digest ?? ''} ${(error as Error)?.message ?? ''}`
          assert.match(detail, /NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK;404/, `${name} must throw the not-found signal, got: ${detail}`)
          return true
        },
        `${name} must not render in this edition`,
      )
    }
  })

  it('contributes no chrome around pages', () => {
    const rendered = AdminLayout({ ctx: NO_CALLER, children: 'child' }) as {
      type: unknown
      props: { children?: unknown }
    }
    // Nothing but the children: no nav, no heading, no wording that would say
    // a staff area exists here.
    assert.equal(rendered.type, Fragment)
    assert.equal(rendered.props.children, 'child')
  })
})
