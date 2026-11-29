---
"@hitly/plugin-http": minor
"@hitly/app": minor
---

Registered callbacks (hitly#222): an operator can register a webhook URL once under **Project settings → Callbacks** with a shared secret and an auth mode, and any ask whose `callback_url` matches that URL exactly is delivered with that auth — no per-request `cb_auth_token` needed.

- Auth modes: `bearer` (`Authorization: Bearer <secret>`), `standard-webhooks` (`webhook-id` / `webhook-timestamp` / `webhook-signature: v1,<base64 HMAC>`), and `hub-signature-256` (`X-Hub-Signature-256: sha256=<hex HMAC of the body>`), each pinned against published vectors (Standard Webhooks reference implementation, GitHub docs) and verified receiver-side both ways.
- The existing `x-hitly-*` header set always accompanies them (`webhook-id` equals `x-hitly-event-id`, so dedupe stays single-valued), and a per-request `cb_auth_token` keeps the `authorization` header, so M0h receivers behave exactly as before. Unregistered URLs are unchanged.
- Matching happens at delivery time on an exact URL comparison, per project: registering after the ask was created still works, a URL registered on another project is never used, and lifecycle POSTs get the same auth as the decision.
- The secret is write-only — stored inside the project credentials (encrypted at rest on HITLy Cloud, where tenant encryption is enabled), never returned by the REST route or the UI (rows show a `sha256` fingerprint prefix), never logged, and never copied onto the approval row or into a resume response. An unusable registered secret fails closed rather than delivering unauthenticated.
- New surface: `GET|POST|PATCH|DELETE /api/v1/projects/[id]/callbacks` (admin-only), a Callbacks project tab with add / rotate / remove, and `@hitly/plugin-http/callback-auth` exports (`buildStandardWebhookHeaders` / `verifyStandardWebhookSignature`, `buildHubSignatureHeaders` / `verifyHubSignature256`, `matchRegisteredCallback`, `parseRegisteredCallbacks`, `standardWebhookKeyBytes`).
