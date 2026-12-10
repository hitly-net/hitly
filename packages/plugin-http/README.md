# @hitly/plugin-http

Generic HTTP pause/resume adapter. The origin supplies `resumeUrl`; on decide HITLy POSTs JSON back.

## Install

```bash
npm install @hitly/plugin-http
```

The adapter is already registered in the HITLy app. Install this in the **receiving**
service when you want the verification helpers — `verifyHttpSignature`,
`verifyStandardWebhookSignature`, `verifyHubSignature256` — instead of reimplementing
them, or in a host that builds deliveries itself. `@hitly/plugin-http/sign`,
`/deliver` and `/callback-auth` expose the pieces the root entry point is assembled
from; `@hitly/core` comes in as a dependency.

## Callback upgrades (M0h)

Default behaviour is unchanged: a **single** POST of the final decision so n8n Wait (`$execution.resumeUrl`) keeps working (`$json.decision`, `$json.id`, `$json.metadata`).

Optional ingest fields:

| Field | Effect |
| --- | --- |
| `cb_auth_token` / `cbAuthToken` | Sent as `Authorization: Bearer …` on every delivery. Stored on the encrypted origin handle; never echoed in API projections, resumeData, metadata, or logs. |
| `lifecycleEvents` | Opt-in list: `presented`, `opened`, `cancelled`, `expired`. Without this, only the final decision POST is sent. |

### HMAC (optional for receivers)

When the project has a `resumeSecret` (already provisioned for every project), deliveries also send:

- `X-HITLy-Timestamp` — Unix seconds
- `X-HITLy-Event-Id` — stable across retries; receivers MUST dedupe
- `X-HITLy-Key-Id` — `hk_` + first 8 hex of SHA-256(secret)
- `X-HITLy-Signature` — hex HMAC-SHA256 over `timestamp + "." + rawBody`

Verification is optional. Baseline for Grok Bot: Bearer + `get_decision`. To verify:

```ts
import { verifyHttpSignature } from "@hitly/plugin-http"

const result = verifyHttpSignature({
  secret: process.env.HITLY_RESUME_SECRET!,
  rawBody, // exact bytes received
  timestampHeader: req.headers["x-hitly-timestamp"],
  signatureHeader: req.headers["x-hitly-signature"],
  keyIdHeader: req.headers["x-hitly-key-id"],
})
if (!result.ok) reject() // missing | bad_timestamp | skew | bad_signature | key_mismatch
```

Reject timestamps older than 5 minutes. Retries reuse the same `X-HITLy-Event-Id`.

### Registered callbacks (operator-configured auth)

Instead of a per-request `cb_auth_token`, an operator can register a callback URL once under **Project settings → Callbacks**. The host stores the registry with the project credentials (encrypted at rest on HITLy Cloud, where tenant encryption is enabled), and the adapter applies it at delivery time: when the ask's `resumeUrl` matches a registered URL **exactly**, the delivery carries that registration's auth and needs no per-request secret.

```jsonc
// projects.credentials
{
  "registeredCallbacks": [
    { "id": "cb_1a2b3c4d5e6f", "url": "https://example.com/hooks/hitly",
      "authMode": "standard-webhooks", "secret": "whsec_…",
      "createdAt": 1735000000, "updatedAt": 1735000000 }
  ]
}
```

| `authMode` | Headers added |
| --- | --- |
| `bearer` | `authorization: Bearer <secret>` |
| `standard-webhooks` | `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>` |
| `hub-signature-256` | `x-hub-signature-256: sha256=<hex>` |

The `x-hitly-*` set above is always sent **alongside** them; `webhook-id` equals `X-HITLy-Event-Id`. A per-request `cb_auth_token` keeps the `authorization` header. A URL with no registration is delivered as before (unauthenticated unless `cb_auth_token` was sent).

Receiver-side verification:

```ts
import { verifyStandardWebhookSignature, verifyHubSignature256 } from "@hitly/plugin-http"

// Standard Webhooks mode — signs "<webhook-id>.<timestamp>.<rawBody>".
const sw = verifyStandardWebhookSignature({
  secret: process.env.HITLY_CALLBACK_SECRET!, // the whsec_… value shown at registration
  rawBody,
  webhookIdHeader: req.headers["webhook-id"],
  timestampHeader: req.headers["webhook-timestamp"],
  signatureHeader: req.headers["webhook-signature"], // space-delimited v1,<base64> list supported
})
if (!sw.ok) reject() // missing | bad_timestamp | skew | bad_signature

// GitHub X-Hub-Signature-256 mode — HMAC-SHA256 over the raw body.
const hub = verifyHubSignature256({
  secret: process.env.HITLY_CALLBACK_SECRET!,
  rawBody,
  signatureHeader: req.headers["x-hub-signature-256"],
})
if (!hub.ok) reject() // missing | bad_signature
```

Bearer mode needs no helper: compare `req.headers.authorization` against `Bearer <secret>` in constant time.

Sending side (for hosts embedding the adapter): `matchRegisteredCallback(credentials, resumeUrl)` resolves the registration, and `buildRegisteredCallbackHeaders`, `buildStandardWebhookHeaders`, `buildHubSignatureHeaders`, `standardWebhookSignature`, `standardWebhookKeyBytes`, `parseRegisteredCallbacks` and `normalizeCallbackUrl` are exported for building or testing those headers. If a registered secret is unusable (e.g. a Standard Webhooks secret that is not base64), the delivery fails closed rather than sending an unauthenticated POST.

### Typed answers

When the decision payload includes `answer`, the callback `type` is `answered` and `answer` carries the typed value (ready for ask_user). Approvals send `answer: null`.

### Amended values

The stored create-once request is never changed. Approver `editedArgs` travel only in the decision/response callback body.
