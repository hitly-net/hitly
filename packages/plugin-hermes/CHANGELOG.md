# @hitly/plugin-hermes

## 0.2.1

### Patch Changes

- 6dbdad3: Release through npm Trusted Publishing (OIDC) with provenance; no code changes.
- Updated dependencies [6dbdad3]
  - @hitly/core@0.2.1

## 0.2.0

### Minor Changes

- 0733de3: Add the Hermes Agent origin plugin: command-approval ingest and kanban block/review cards. Resume is origin-side (transport poll / kanban CLI).

### Patch Changes

- 7b53640: Answer-gating follow-ups from the hitly#96 Test gate:

  - Evidence: the decided event's `oversight` block now carries the reviewer's typed `reason` alongside `response`/`edit_reason` (`EvidenceOversight.reason`, hitl-spec 4.1).
  - Web: the typed `reason` is stored and forwarded verbatim (trimming only for the emptiness check); a host refusal no longer loses what the reviewer typed, and a failed opens report shows a retry notice instead of swallowing the error (middle-click opens are recorded too).
  - Web/mobile: `mustOpen` gates every answer consistently, `ignore` included, matching the host rule (pinned by core tests). `GET /api/v1/approvals/{id}` now returns `openedRefs`, the requesting reviewer's recorded opens, and the mobile must-open checklist hydrates from them.
  - Mobile: the reason sheet keeps the typed reason when a submit is refused or fails.
  - Hermes, OpenShell and Temporal plugins forward the reviewer's `reason` on resume.
  - Docs: `docs/mobile.md` gains _Decide & answer gating_ and _Open a context item_ sections (decide body, `reason`, 400 `fields`, `ref`/`mustOpen`/`reasonRequired`, opens API); the plugin-http README documents the gating fields and the resume payload.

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
