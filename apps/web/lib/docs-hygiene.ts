import assert from 'node:assert/strict'

/**
 * Shared hygiene rules for the public text surfaces (llms.txt, llms-full.txt,
 * the agent guide). Kept in one place so the two suites cannot drift.
 */

/**
 * The staff-only area is not part of the product customers use, so it must
 * never surface in anything an agent or crawler reads: neither its paths,
 * its role names, nor the configuration that populates them. Patterns are
 * anchored so ordinary prose such as "owner/admin" does not trip them.
 */
export const ADMIN_BANNED: RegExp[] = [
  /(^|[\s(`"'=])\/admin(\/|\b)/m,
  /hitly\.net\/admin/,
  /\bstaff role/i,
  /\badmin console\b/i,
  /\bstaff_(admin|viewer)\b/,
  /\bHITLY_ADMIN_/,
]

/**
 * One phrase per ADMIN_BANNED pattern, each of which must match. Without the
 * canaries a broken pattern would keep the suite green while the surface leaks.
 */
export const ADMIN_BANNED_CANARIES: string[] = [
  'open /admin/staff to manage the roster',
  'sign in at https://hitly.net/admin',
  'assign a staff role from there',
  'the admin console lists every workspace',
  'promote the operator to staff_admin',
  'HITLY_ADMIN_STAFF_ADMINS=ops@example.com',
]

/** Assert a public surface carries no staff-area traces, and that the rules bite. */
export function assertStaffAreaAbsent(body: string, surface: string): void {
  assert.equal(ADMIN_BANNED_CANARIES.length, ADMIN_BANNED.length, 'one canary per staff-area pattern')
  ADMIN_BANNED.forEach((pattern, index) => {
    assert.ok(pattern.test(ADMIN_BANNED_CANARIES[index]), `staff-area pattern does not match its canary: ${pattern}`)
  })
  for (const pattern of ADMIN_BANNED) {
    assert.ok(!pattern.test(body), `${surface} leaks the staff area (pattern ${pattern})`)
  }
}
