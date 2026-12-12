# Child accounts: suspend or delete by id (ops runbook)

HITLy is a business product and is not for children (privacy notice §12).
When someone reports that an account belongs to a child, staff suspend or
delete it by user id. This page is the full contract: how a report arrives,
who may act, the endpoint and command shapes, and what each action
guarantees.

## How a report arrives

The public [support page](../apps/web/app/support/page.tsx) (`/support`) carries a
**"Report an account belonging to a child"** section: reporters email
support@hitly.net with "Privacy" in the subject and any identifiers they
have (account id or email, workspace name or URL, what they observed). The
privacy notice §12 links back to that route. Reports about a self-run
(open-source) install go to that install's own operator — we do not administer
self-hosted deployments.

## Handling the report itself

- **Acknowledge every report** to the reporter when it arrives.
- **Never share the reporter's identity** with the account owner or with any
  organisation involved — not in the suspension notice, not in a support
  reply, not on request.
- **Keep the report only as long as the case needs it**, then delete it
  along with the account data. There is no fixed retention period; the
  test is the case, not the calendar.

## Who may act

Only HITLy Cloud staff. The staff guard, the step-up check, and the audit
log are part of the hosted service; the open-source repository carries only
the thin route wrappers and the shared cores. In the OSS edition every route
below answers `404`, indistinguishable from a path that does not exist.
Everything fails closed: foreign-origin mutations are `403`, non-JSON bodies
are `415`, and a caller without a staff role never learns the route exists.

## Endpoints

All three are JSON `POST`s, require a fresh step-up ticket, and refuse to
operate on the caller's own account (`403 self_action`).

| Endpoint | Body | Effect |
| --- | --- | --- |
| `POST /api/v1/admin/users/:userId/suspend` | `{ reason }` | Flag the account and revoke every session |
| `POST /api/v1/admin/users/:userId/unsuspend` | `{ reason }` | Clear the flag; access is restored |
| `POST /api/v1/admin/users/:userId/delete` | `{ reason, resolve? }` | Run the full account deletion for that user |

A child-safety report uses `reason: "child_safety"`.

Step-up: call `POST /api/v1/admin/reauth` with `{ action, targetId, password }`
(`action` one of `user.suspend`, `user.unsuspend`, `user.delete`) to receive a
single-use ticket, valid 300 seconds and bound to that actor, action, and
target. Send it back as the `x-hitly-admin-reauth` header (or
`body.reauthTicket`). Without it, or with a spent/mismatched ticket, the
action is refused `403 reauth_required` before anything changes.

Responses: `200 { ok: true, userId, changed }` for suspend/unsuspend,
`200 { ok: true, userId }` for delete. Refusals: `404 target_not_found`,
`400 invalid_reason` (with the allowed codes), `403 self_action`,
`409 deletion_blocked`, `400 invalid_resolution`.

## Reason codes

Every action requires one policy code:

| Code | When |
| --- | --- |
| `child_safety` | A report that the account belongs to a child — the code for the flow on this page |
| `tos_violation` | Terms of service breach |
| `abuse` | Misuse harming others |
| `legal` | Legal or regulatory instruction |
| `support_other` | Anything else support needs a record for |

## What suspension does

Suspension is a flag on the user row (`suspended_at`, `suspension_reason`).
The mutation, the revocation of every existing session, and the audit row
share one transaction — there is no window where one happened without the
others. From then on every sign-in method — email/password, passkey, and
social — is refused with the neutral message **"This account is suspended.
Contact support."** (the login page shows it as a banner), and the suspended
user's live cookies are already gone. Unsuspending clears the flag; the user
signs in again normally. Suspension does not touch workspaces, project API
keys, or data — and it does **not** stop project API keys, outbound email, or
push: a suspended account's integrations keep working until they are deleted
with the account. Suspension is reversible containment while you prepare the
delete, not an end state — go on to delete promptly.

## What deletion does

Delete-by-id runs **the exact same single-transaction cascade the account
holder's self-service flow uses**: workspace contents are removed, decision
records are anonymised, security events are re-keyed for retention, invites
and verifications are cleared, and the user row is deleted. After the commit
the account-holder confirmation email and the API-key review notices go out,
same as self-service.

### Blockers and resolutions

Self-service refuses to delete when the user is the sole owner of a shared
workspace (`sole_owner_of_shared`) or still holds a workspace with a live paid
plan (`active_subscription`). Operators are not blocked by these — but each
must be **explicitly resolved**, and the resolution is recorded in the audit
row. An unresolved delete returns `409` with the blocked list:

```json
{ "error": "deletion_blocked",
  "blockedWorkspaces": [{ "id": "ws_1", "name": "Acme", "reason": "sole_owner_of_shared" }] }
```

Resolve via the `resolve` object (or the CLI flags below):

| Resolution | Shape | Meaning |
| --- | --- | --- |
| `transferOwnership` | `{ "<workspaceId>": "<newOwnerId>" }` | Keep the workspace; hand ownership to a member |
| `deleteBlockedWorkspaces` | `true` or `["ws_1", ...]` | Delete the shared workspaces the user sole-owns |
| `billingEnded` | `true` or `["ws_1", ...]` | Acknowledge billing for a workspace has ended |
| `billingTransferred` | `true` or `["ws_1", ...]` | Acknowledge billing for a transferred workspace has moved with it |

A billing ruling must match what the delete actually does with the
workspace. A transferred workspace on a live paid plan accepts
`billingEnded` or `billingTransferred`. A deleted one accepts only
`billingEnded` — `billingTransferred` clears nothing there, and the delete
returns `409` with nothing changed. `billingTransferred` is valid only where
ownership is transferred in the same run; spent on a workspace that is not
being transferred it is refused `400 invalid_resolution`. A paid workspace
the user co-owns is not a billing gate at all: it stays with its other
owners and the delete removes only this user's membership — a ruling naming
it is refused as a mistake in the request. If the user is the billing
contact of such a workspace, move billing to a remaining owner before
deleting them. A blanket `true` is accepted only when exactly one workspace
needs a ruling; with more, name the covered workspace ids.

Stale ids, transfers to the deleted user, transfers to non-members, or
billing rulings naming a workspace this user does not own on a live paid plan
are refused `400 invalid_resolution` — nothing runs partially.

## Operator CLI

The same cores, from the hosted server itself:

```bash
yarn user-ops suspend   <userId> --reason child_safety
yarn user-ops unsuspend <userId> --reason support_other
yarn user-ops delete    <userId> --reason child_safety \
  --transfer ws_1:u_newowner --delete-blocked ws_2 --billing-ended
```

Requires `DATABASE_URL`; `delete` also needs the security-event HMAC key
(`HITLY_SECURITY_EVENT_HMAC_KEY`, or `BETTER_AUTH_SECRET` as fallback). Output
is one secret-free JSON line; nothing prints emails or keys.

## Audit expectations

Each suspend, unsuspend, and delete writes one append-only row to the
hosted audit trail: actor (id, email, role — `null` for the CLI, whose rows
carry `detail.channel: "ops_cli"`), action (`user.suspend`, `user.unsuspend`,
`user.delete`), target user id, `detail` with the reason code (and the
resolutions for a delete), and the caller's IP. The delete's audit row is
written inside the deletion transaction: if the audit write fails, the whole
delete rolls back. No writer, no action — an operation that cannot record
itself refuses to run. Failed step-up attempts are logged the same way —
never with a password or a live ticket.

## Self-hosted (OSS) note

The open-source edition ships no staff area: every endpoint above answers
`404`, and there is no OSS CLI. A self-hosted operator handles child-safety
reports against their own deployment directly; this runbook documents the
hosted service.
