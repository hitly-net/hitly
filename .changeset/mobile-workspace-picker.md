---
"@hitly/app": patch
"@hitly/mobile": patch
"@hitly/db": patch
---

Mobile workspace picker works (hitly#250). The client called `GET /api/v1/workspaces`
and `POST /api/v1/workspaces/current` and neither route existed, so the picker
rendered nothing, no `x-hitly-workspace-id` header was ever sent, and a reviewer
in more than one workspace was served whichever membership the database happened
to return first — usually an empty personal space, making the mobile inbox and
projects look empty while the web app showed work.

- Host: `lib/workspaces-route.ts` implements both endpoints (dependency-injected,
  like `registered-callbacks-route.ts`) outside `withApiTenant`, so a user with no
  memberships gets `200 { "workspaces": [], "currentId": null }` instead of the
  tenant `404`. Switching re-checks membership (`403` otherwise, `400` with no id)
  and mirrors the pick into the `hitly-workspace-id` cookie.
- Host: workspace selection is deterministic in one place —
  `pickCurrentWorkspace` / `compareWorkspaceMemberships`
  (`lib/workspace-selection.ts`), used by the web context, the API session and
  the new endpoint, with `MEMBERSHIP_ORDER` (`lib/workspace.ts`) as its SQL
  mirror on the same keys. Owner/admin workspaces first, then most recently
  used, then oldest membership, then the workspace id; never an arbitrary row.
  New `memberships.last_used_at` (migration 0021) is touched by the API and the
  web switcher.
- Mobile: workspace and inbox failures are surfaced instead of swallowed —
  `workspacesError` renders a banner with Retry in the picker (which keeps showing
  the list it already has), a failed inbox refresh keeps its rows rather than
  looking empty, the Open scope reads "Nothing pending.", the inbox header names
  the workspace it is listing (and routes to the picker when there is more than
  one), and an unloadable approval detail offers Retry and Back to inbox instead
  of a dead-end `Not found`.
- Tests: `apps/mobile/src/api-route-contract.test.ts` fails if any path
  `hitly-client.ts` calls has no route handler in `apps/app` exporting that method —
  the gap that hid this bug. `lib/workspaces-route.live.test.ts` proves against a
  real database that the list never contains another user's workspace, that
  switching to one is refused without writing to their membership, and that the
  SQL and JavaScript orders agree on the tie-break.
- Docs: `docs/mobile.md` and `docs/architecture/rest-api.md` document the endpoints,
  the statuses, and *Workspace selection*.
