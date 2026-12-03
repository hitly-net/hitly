# Changelog

Notable changes to HITLy, newest first. Every tagged version has a matching
[GitHub Release](https://github.com/hitly-net/hitly/releases) carrying the installable assets — currently the
signed Android APK and its SHA-256 checksum. See
[Releases and versioning](https://hitly.net/docs/releases) for what the numbers mean.

## v0.9.0 — 2026-12-03

First tagged release. Everything below works today, self-hosted (Apache-2.0) or on
[HITLy™ Cloud](https://cloud.hitly.net/signup).

### Review inbox

- One queue across every project a reviewer can see, on the web and on mobile, instead of one approval screen
  per origin framework.
- Work arrives as an [envelope](https://hitly.net/docs/envelope): the action and its arguments, who asked,
  context, attachments and external links, and which decisions the origin allows.
- Decisions are `accept`, `reject`, `edit`, `respond`, `ignore`, or `cancel`. An origin can narrow that to a
  plain yes/no gate.
- Structured answers next to the decision — single choice, multiple choice, number, free text, and yes/no — so
  a reviewer can hand back the value a run is waiting on, not just a verdict.
- Attachments and links can require a reviewer to open them before any answer is accepted (`mustOpen`), so
  nothing gets approved unread.
- A required reason on the decisions an origin chooses, per-field edit validation, delegate to another project
  member with a note, force-cancel when the origin run is gone, and per-project SLA deadlines.

### Origins and integrations

- **Mastra** — `suspend()` / `resume()` / `bail()` via `@hitly/plugin-mastra`.
- **Mastra Factory** — approvals from Factory work-item sessions via `@hitly/mastra-factory-plugin`.
- **LangGraph** — `interrupt(HumanInterrupt)` mapped onto the envelope via `@hitly/plugin-langgraph`.
- **Temporal** — `condition()` plus a `hitly.decision` signal via `@hitly/plugin-temporal`.
- **Hermes** — approval transport and `kanban_block` via `@hitly/plugin-hermes`.
- **HTTP** — any caller with a callback: n8n Wait, custom services, your own resume endpoint.
- **OpenShell** — the gRPC review-token adapter ships in `@hitly/plugin-openshell`; it is not yet offered at
  project creation.
- A new origin is one adapter against `@hitly/core`; reviewers keep using the same inbox. Runnable examples for
  each sit in `examples/`.

### HTTP API and MCP server

- `/api/v1` for ingest, decision, retry-resume, cancel (reviewer or requester), inbox, and inbox summary,
  authenticated with project API keys (`hitly_…`) and rate-limited per key.
- Five MCP tools — `request_approval`, `ask_user`, `get_decision`, `list_pending`, `cancel` — over a stateless
  `POST /mcp`, so a bot or agent can ask a human directly. Reviewer sign-in for MCP clients on Cloud goes
  through OAuth; everywhere else uses a project API key. See the
  [MCP server docs](https://hitly.net/docs/mcp).

### Audit, evidence, and governance

- The audit trail records requested, decided, and resumed — plus presentations, opens, and delegations — on the
  work item and in the API.
- Per-project evidence sinks (HTTP or S3-compatible) receive `hitly.evidence.v1` events — content-hashed with
  SHA-256 over canonical JSON, and keyed by `approval_id` so an approval's events form one chain — and are
  fail-closed on `decided`: a decision does not resume the origin if its evidence cannot be written.
- OpenTelemetry trace export to Phoenix, Tempo, Honeycomb, or any OTLP/HTTP endpoint, per workspace, fail-open,
  with no raw arguments in spans.
- Origin callbacks are HMAC-signed with per-project webhook keys that rotate with an overlap window, separate
  from the secret an origin uses to poll for its decision.
- Workspaces as the org, team roles, project roles (`admin` / `user` / `reader`), project statuses
  (`live` / `paused` / `archived`), and retention windows that purge closed items and audit events on Cloud
  plans.

### Mobile reviewer app

- Expo (React Native) app for iOS and Android: sign into Cloud or a hosted instance, work the inbox, decide
  from a notification.
- Push to registered devices on ingest, alongside email, with deep links that open the exact work item.
- Workspace settings, project list, project inbox, and project config on device. Admin stays on the web.
- Android ships as a signed APK on each GitHub Release with a SHA-256 checksum beside it — verify the checksum,
  then sideload. iOS builds from source with `scripts/build-ios.sh`.

### Cloud and self-host

- Self-host is Apache-2.0: Postgres 16 through `docker compose`, `yarn db:migrate`, `yarn build && yarn start`,
  inbox on `:3001`. Telemetry is off unless you opt in.
- HITLy™ Cloud is open for sign-up at [cloud.hitly.net/signup](https://cloud.hitly.net/signup), with plans that
  set monthly decisions, seats, and the retention window.
- Account security: email verification, TOTP with recovery codes, passkeys, and a self-serve account deletion
  flow.

### Versioning

- Product surfaces — reviewer web app, mobile app, MCP server, self-host app — now read `0.9.0`, and `v0.9.0`
  is the first tag and GitHub Release.
- The `0.x` HTTP and MCP surfaces can still change. A breaking change to either gets an entry here, in the
  release that makes it, naming the migration.
- `1.0` means those surfaces are stable; it follows reviewer and integrator feedback on
  [hitl-spec](https://github.com/hitly-net/hitl-spec), the envelope HITLy is built on.
