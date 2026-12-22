---
"@hitly/plugin-http": patch
---

Registered callbacks: opt-in "Receive decisions with no callback_url". An operator can tick a
per-callback switch under **Project settings → Callbacks** so that entry also receives the decisions of asks that were
created *without* a `callback_url` — previously such an ask made zero outbound calls. Each opted-in entry is delivered
independently and authenticated with **its own** stored secret and auth mode (Bearer, Standard Webhooks, or
X-Hub-Signature-256), alongside the usual `x-hitly-*` signature set, and one unreachable receiver does not stop the
others; a failed delivery surfaces as `failed_resume` the same way a single callback failure does. A retry re-sends to
**every** opted-in entry under the same event id, so receivers must dedupe on it.

It is fail-closed and never a guess: the option defaults to off, a stored row without the field stays off, nothing is
ever delivered to the request host or the browser origin, and an ask that *does* specify a `callback_url` is still
delivered to that URL alone — it never fans out to other registrations. Expiry, cancellation, and ignored asks send
nothing to opted-in entries; lifecycle events are unaffected.

Adds `selectRegisteredCallbacksForDecisionFanout()` and the optional
`RegisteredCallback.receiveDecisionsWithoutCallbackUrl` flag to the adapter's callback-auth surface.

Note on rollback: the flag is stored inside the project's callback registry JSON. Rolling back to a version that does
not know the flag keeps stored rows readable, but any later edit to the callbacks list through the older version
rewrites the whole registry and drops the opt-ins, so re-check the switches after a downgrade.
