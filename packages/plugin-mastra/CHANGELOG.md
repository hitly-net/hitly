# @hitly/plugin-mastra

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

- ba3961f: Carry origin reviewer context: markdown, external URLs, and declared attachments on the approval envelope.
- ba3961f: Resume Mastra agents after HITLy decisions, in addition to workflows.
- ba3961f: Store the origin resume response on each inbox decision.

### Patch Changes

- 114ef75: Use HITLy (not Hitly) in user-visible mail From names and error copy.
- 1d8d156: Publish the SDK packages to npm. Each now ships a compiled `dist/` build with type declarations and `exports` that point at it, so `npm install @hitly/core @hitly/plugin-mastra` (or `-langgraph`, `-temporal`, `-http`, `-hermes`) works in any Node project instead of requiring the monorepo or copied source. Internal dependencies moved from `*` to caret ranges so the installed set stays coherent.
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
