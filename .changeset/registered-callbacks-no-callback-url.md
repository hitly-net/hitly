---
"@hitly/plugin-http": patch
---

Registered callbacks: opt-in "Receive decisions with no callback_url" (hitly-cloud#158). An operator can tick a
per-callback switch under **Project settings → Callbacks** so that entry also receives the decisions of asks that were
created *without* a `callback_url` — previously such an ask made zero outbound calls. Each opted-in entry is delivered
independently and authenticated with **its own** stored secret and auth mode (Bearer, Standard Webhooks, or
X-Hub-Signature-256), alongside the usual `x-hitly-*` signature set, and one unreachable receiver does not stop the
others; a failed delivery surfaces as `failed_resume` the same way a single callback failure does.

It is fail-closed and never a guess: the option defaults to off, a stored row without the field stays off, nothing is
ever delivered to the request host or the browser origin, and an ask that *does* specify a `callback_url` is still
delivered to that URL alone — it never fans out to other registrations. Lifecycle events are unaffected.

Adds `selectRegisteredCallbacksForDecisionFanout()` and the optional
`RegisteredCallback.receiveDecisionsWithoutCallbackUrl` flag to the adapter's callback-auth surface.
