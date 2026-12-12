/**
 * Pure logic behind the inbox header's workspace · project filter (issue #352).
 *
 * "Scope" already means the Open/All/Closed tab in this app (InboxScopeTabs),
 * so the project narrowing is consistently named the *project filter*.
 *
 * No React or React Native imports: this is unit-tested with node:test, like
 * inbox-scope-param.ts.
 */

export const ALL_PROJECTS_LABEL = 'All projects'

/** Separator between the workspace and the project in the header label. */
const LABEL_SEPARATOR = ' · '

/**
 * Sanitize a persisted `projectId` before trusting it: device storage is
 * user-tamperable and older records never had the field, so anything but a
 * non-empty string means "All projects".
 */
export function parseInboxProjectId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** Minimal shape needed to validate/filter by a project; keeps this module RN- and import-free. */
export type InboxFilterProject = { id: string }

/**
 * The `projectId` the inbox should actually request for a stored selection.
 *
 * `undefined` (= All projects) unless the stored id is among the *loaded*
 * visible projects: while the list is still loading we must not send a
 * projectId we cannot validate, and when a stored project has been deleted
 * (or unshared) the filter silently falls back to All projects rather than
 * showing a permanently empty inbox.
 */
export function resolveInboxProjectFilter(
  storedProjectId: string | undefined,
  projects: readonly InboxFilterProject[] | null,
): string | undefined {
  if (!storedProjectId || !projects) return undefined
  return projects.some((project) => project.id === storedProjectId) ? storedProjectId : undefined
}

/**
 * True when a stored project survived into a loaded list that no longer
 * contains it — the screen uses this to persist the All-projects fallback
 * once, so a deleted project does not re-trigger resolution on every launch.
 * (While the list is unloaded it is "unknown", not "stale".)
 */
export function isStaleInboxProjectFilter(
  storedProjectId: string | undefined,
  projects: readonly InboxFilterProject[] | null,
): boolean {
  if (!storedProjectId || !projects) return false
  return !projects.some((project) => project.id === storedProjectId)
}

/**
 * Header text: `"Acme · Billing bot"` / `"Acme · All projects"`. An unknown
 * project name falls back to the All label — the header must never show a
 * stale name for a project that is no longer visible.
 */
export function inboxFilterLabel(
  workspaceName: string,
  projectName: string | null | undefined,
): string {
  return `${workspaceName}${LABEL_SEPARATOR}${projectName || ALL_PROJECTS_LABEL}`
}

/**
 * Screen-reader label for the header control, so VoiceOver/TalkBack announce
 * both active values (the visible text uses a middot a reader may skip).
 */
export function inboxFilterControlLabel(
  workspaceName: string,
  projectName: string | null | undefined,
): string {
  return `Inbox filter, ${workspaceName}, ${projectName || ALL_PROJECTS_LABEL}`
}
