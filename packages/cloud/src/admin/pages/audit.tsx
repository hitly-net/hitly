import { adminNotFound, type AdminContext } from '../guard'

/**
 * Activity-log surface of the hosted staff area. Absent in the open-source
 * edition, so it renders the same 404 as an unknown path.
 */
export function AdminAudit(_props: { ctx: AdminContext }): never {
  adminNotFound()
}
