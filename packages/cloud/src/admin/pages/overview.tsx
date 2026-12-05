import { adminNotFound, type AdminContext } from '../guard'

/**
 * Overview surface of the hosted staff area. No such area exists in the
 * open-source edition, so this renders the same 404 as an unknown path.
 */
export function AdminOverview(_props: { ctx: AdminContext }): never {
  adminNotFound()
}
