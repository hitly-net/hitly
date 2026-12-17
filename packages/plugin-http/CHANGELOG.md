# @hitly/plugin-http

## 0.2.1

### Patch Changes

- 6dbdad3: Release through npm Trusted Publishing (OIDC) with provenance; no code changes.
- Updated dependencies [6dbdad3]
  - @hitly/core@0.2.1

## 0.2.0

### Minor Changes

- e1ac8da: Enforce answer gating on approvals (hitl-spec §3.6, §3.7, §7):

  - `reasonRequired`: answer values that need a reviewer reason before submit. Binary-shaped requests default to `["reject"]` when the field is absent (spec 3.6); an explicitly sent `reasonRequired: []` is now kept as `[]` by HTTP and Mastra ingest, so callers can opt out of that default. The web approval UI prompts for the reason, and the mobile app now prompts for a required reason and sends `reason` with the decision. The host re-validates on submit and refuses invalid answers with field errors instead of resuming the origin.
  - `mustOpen`: context links/attachments can declare `mustOpen: true`. Answer controls stay locked for a reviewer until they have opened each must-open item; opens are recorded as `opened` audit events with `openedAt`, per reviewer, via the new `POST /api/v1/approvals/{id}/opens` route. The host refuses answers that skip must-open items. The mobile app now shows the must-open checklist and records opens through that route (context links/attachments route through the opens API too).
  - HTTP and Mastra ingest now carry `ref`, `mustOpen` and `reasonRequired` from the request body into the envelope; malformed `reasonRequired` (values that are not allowed answer values) and duplicate context refs are refused at ingest with per-field errors.
  - API note (minor): callers rejecting a binary accept/reject request without a reason now get HTTP 400 with a `fields` array of per-field errors instead of the answer being accepted.

- 0733de3: Rename the n8n origin plugin to a generic HTTP callback adapter (`resumeUrl`). Echo ingest `metadata` on resume and on the envelope.
- b0fa46e: Registered callbacks (hitly#222): an operator can register a webhook URL once under **Project settings → Callbacks** with a shared secret and an auth mode, and any ask whose `callback_url` matches that URL exactly is delivered with that auth — no per-request `cb_auth_token` needed.

  - Auth modes: `bearer` (`Authorization: Bearer <secret>`), `standard-webhooks` (`webhook-id` / `webhook-timestamp` / `webhook-signature: v1,<base64 HMAC>`), and `hub-signature-256` (`X-Hub-Signature-256: sha256=<hex HMAC of the body>`), each pinned against published vectors (Standard Webhooks reference implementation, GitHub docs) and verified receiver-side both ways.
  - The existing `x-hitly-*` header set always accompanies them (`webhook-id` equals `x-hitly-event-id`, so dedupe stays single-valued), and a per-request `cb_auth_token` keeps the `authorization` header, so M0h receivers behave exactly as before. Unregistered URLs are unchanged.
  - Matching happens at delivery time on an exact URL comparison, per project: registering after the ask was created still works, a URL registered on another project is never used, and lifecycle POSTs get the same auth as the decision.
  - The secret is write-only — stored inside the project credentials (encrypted at rest on HITLy Cloud, where tenant encryption is enabled), never returned by the REST route or the UI (rows show a `sha256` fingerprint prefix), never logged, and never copied onto the approval row or into a resume response. An unusable registered secret fails closed rather than delivering unauthenticated.
  - New surface: `GET|POST|PATCH|DELETE /api/v1/projects/[id]/callbacks` (admin-only), a Callbacks project tab with add / rotate / remove, and `@hitly/plugin-http/callback-auth` exports (`buildStandardWebhookHeaders` / `verifyStandardWebhookSignature`, `buildHubSignatureHeaders` / `verifyHubSignature256`, `matchRegisteredCallback`, `parseRegisteredCallbacks`, `standardWebhookKeyBytes`).

### Patch Changes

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
- ba3961f: Store the origin resume response on each inbox decision.
- Updated dependencies [7b53640]
- Updated dependencies [e1ac8da]
- Updated dependencies [ba3961f]
- Updated dependencies [d503920]
- Updated dependencies [9cf87f0]
- Updated dependencies [ba3961f]
- Updated dependencies [ba3961f]
- Updated dependencies [0733de3]
- Updated dependencies [fca3564]
- Updated dependencies [114ef75]
- Updated dependencies [0733de3]
- Updated dependencies [1ad4288]
- Updated dependencies [1d8d156]
- Updated dependencies [9b2d770]
- Updated dependencies [bd8bc8c]
- Updated dependencies [934dead]
- Updated dependencies [ba3961f]
  - @hitly/core@0.2.0
