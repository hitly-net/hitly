# @hitly/core

## 0.2.1

### Patch Changes

- 6dbdad3: Release through npm Trusted Publishing (OIDC) with provenance; no code changes.

## 0.2.0

### Minor Changes

- e1ac8da: Enforce answer gating on approvals (hitl-spec §3.6, §3.7, §7):

  - `reasonRequired`: answer values that need a reviewer reason before submit. Binary-shaped requests default to `["reject"]` when the field is absent (spec 3.6); an explicitly sent `reasonRequired: []` is now kept as `[]` by HTTP and Mastra ingest, so callers can opt out of that default. The web approval UI prompts for the reason, and the mobile app now prompts for a required reason and sends `reason` with the decision. The host re-validates on submit and refuses invalid answers with field errors instead of resuming the origin.
  - `mustOpen`: context links/attachments can declare `mustOpen: true`. Answer controls stay locked for a reviewer until they have opened each must-open item; opens are recorded as `opened` audit events with `openedAt`, per reviewer, via the new `POST /api/v1/approvals/{id}/opens` route. The host refuses answers that skip must-open items. The mobile app now shows the must-open checklist and records opens through that route (context links/attachments route through the opens API too).
  - HTTP and Mastra ingest now carry `ref`, `mustOpen` and `reasonRequired` from the request body into the envelope; malformed `reasonRequired` (values that are not allowed answer values) and duplicate context refs are refused at ingest with per-field errors.
  - API note (minor): callers rejecting a binary accept/reject request without a reason now get HTTP 400 with a `fields` array of per-field errors instead of the answer being accepted.

- ba3961f: Add workspace plan retention for completed inbox items and closed-status helpers for housekeeping.
- 9cf87f0: Evidence: adds the `delegated` event type and the optional `delegation` block on an evidence event (`hitl-spec` 4.1). One event is appended for every hand-off of an open work item — who delegated it, who held it before, who received it, and the optional note — so the chain shows how the item reached the reviewer who decided it. `delegated` is appended to `EvidenceEventType` and `EvidenceEvent.delegation` is additive; the `hitly.evidence.v1` spec string and every existing event shape are unchanged.
- ba3961f: Carry origin reviewer context: markdown, external URLs, and declared attachments on the approval envelope.
- ba3961f: Add cancelled work-item status and a cancel decision to force-close items the origin can no longer resume.
- 0733de3: Add the Hermes Agent origin plugin: command-approval ingest and kanban block/review cards. Resume is origin-side (transport poll / kanban CLI).
- fca3564: Add `LISTED_PLUGIN_IDS` and `isListedPluginId` for the plugins offered when creating a project. OpenShell is no longer listed as an integration; existing OpenShell projects stay valid.
- 0733de3: Rename the n8n origin plugin to a generic HTTP callback adapter (`resumeUrl`). Echo ingest `metadata` on resume and on the envelope.
- 9b2d770: Switch the server schema to Postgres and stamp `workspace_id` on every tenant row so Cloud can add RLS without leaking envelopes.
- 934dead: Self-hosted is unlimited: tier checks are skipped entirely on the OSS edition and for the `self-hosted` workspace plan. Gates and quotas (`limit()`/`checkQuota`) return allowed/unlimited and feature checks (`can()`) return allowed without ever reading `tier_limits` or `tier_entitlements`, so missing rows, empty tables, or an unreachable database can no longer refuse self-hosted actions (creating projects, inviting members, creating API keys, recording decisions). Cloud plans (`solo`/`pro`/`team`/`enterprise`) keep the existing fail-closed behavior, and unknown limit keys or feature names still deny everywhere as coding errors. `@hitly/core` exports `UNLIMITED_PLANS`, `UnlimitedPlan`, and `isUnlimitedPlan()`.
- ba3961f: Store the origin resume response on each inbox decision.

### Patch Changes

- 7b53640: Answer-gating follow-ups from the hitly#96 Test gate:

  - Evidence: the decided event's `oversight` block now carries the reviewer's typed `reason` alongside `response`/`edit_reason` (`EvidenceOversight.reason`, hitl-spec 4.1).
  - Web: the typed `reason` is stored and forwarded verbatim (trimming only for the emptiness check); a host refusal no longer loses what the reviewer typed, and a failed opens report shows a retry notice instead of swallowing the error (middle-click opens are recorded too).
  - Web/mobile: `mustOpen` gates every answer consistently, `ignore` included, matching the host rule (pinned by core tests). `GET /api/v1/approvals/{id}` now returns `openedRefs`, the requesting reviewer's recorded opens, and the mobile must-open checklist hydrates from them.
  - Mobile: the reason sheet keeps the typed reason when a submit is refused or fails.
  - Hermes, OpenShell and Temporal plugins forward the reviewer's `reason` on resume.
  - Docs: `docs/mobile.md` gains _Decide & answer gating_ and _Open a context item_ sections (decide body, `reason`, 400 `fields`, `ref`/`mustOpen`/`reasonRequired`, opens API); the plugin-http README documents the gating fields and the resume payload.

- d503920: Name the file extension in every relative import inside `@hitly/core`, so the package source loads under Node's built-in TypeScript support (for example when the Mastra dev server loads `@hitly/core/destination-check`).
- 114ef75: Use HITLy (not Hitly) in user-visible mail From names and error copy.
- 1ad4288: M0h HTTP plugin callback upgrades (hitly#106), all pinned by tests:

  - Callback auth: `cb_auth_token` sends a per-request Bearer header and is stripped at ingest everywhere it could hide (origin handle AND the caller metadata bag); reviewers never see it in `GET /api/v1/approvals/:id` (`origin`, `envelope.origin`, `origin.resumeHandle`) or in `/original-request` (`canonicalPayload`), including legacy rows (real-Postgres canary tests).
  - 5xx safety: after the retry schedule is exhausted the receiver's error body is never stored or served (`body: null`, MU12).
  - HMAC: deliveries sign `"<unix seconds>.<raw body>"` with a DEDICATED per-project webhook key registry (`credentials.webhookSigningSecrets`, key id advertised in `X-HITLy-Key-Id`) - never with the resume secret (`HITLY_RESUME_SECRET`, which authenticates origin->HITLy polls). Rotation keeps the outgoing key verifiable for an overlap window; receiver-side `verifyHttpSignature` accepts both keys inside it and refuses after. Known-answer vector tests recompute the MAC over the exact bytes captured on the wire plus the timestamp header.
  - SSRF: every attempt (retries included) and every lifecycle POST re-runs the destination check on freshly-resolved, pinned DNS; a flip to private/metadata space is refused without a second connect (production refusal test for lifecycle delivery).
  - Retries: 5xx/429/408/425 and transient connect/timeout destination failures are retried with jittered backoff; policy refusals fail closed after one attempt.
  - Dedupe: the event id is stable per logical delivery across host retries (`retryResume`) - persisted in `deliveryEventIds` or derived deterministically from (approval, event).
  - Lifecycle events (opt-in): opted-in requests additionally receive `presented`, `opened`, `cancelled` and `expired` POSTs from the real host call sites; the default stays the single final-decision POST and a failing lifecycle receiver never fails the reviewer action.
  - Typed answers: `parseDecisionBody` carries the reviewer's typed `answer` through to the origin callback (`type: 'answered'`) instead of dropping it; malformed answers are refused at parse time (400), never silently stripped.
  - Housekeeping: `affectedRows()` now reads the node-postgres `rowCount` (Postgres UPDATEs previously counted as 0, zeroing the expire sweep's report and blocking scheduler claims).

- 1d8d156: Publish the SDK packages to npm. Each now ships a compiled `dist/` build with type declarations and `exports` that point at it, so `npm install @hitly/core @hitly/plugin-mastra` (or `-langgraph`, `-temporal`, `-http`, `-hermes`) works in any Node project instead of requiring the monorepo or copied source. Internal dependencies moved from `*` to caret ranges so the installed set stays coherent.
- bd8bc8c: Add project lifecycle statuses (`live`, `paused`, `archived`) so a workspace admin can pause ingest, archive a project out of the inbox, and delete it only after archive.
