# @hitly/mcp — HITLy MCP server (M1)

Remote [MCP](https://modelcontextprotocol.io) server that lets a bot ask a human (on HITLy web or mobile) for an approval or an answer. Streamable HTTP at **`/mcp`** (hosted as `https://mcp.hitly.net/mcp`). Async-first: every create returns immediately with `state: "pending"`; there is no wait or long-poll.

## Tools

| Tool | Title | What it does | Host call |
| --- | --- | --- | --- |
| `request_approval` | Request approval | Approve / Reject / Ignore an action. Returns `requestId`, `state`, `replayed`, `argsHash`, `deadline`, `reviewUrl`. | `POST /api/v1/approvals` (HTTP plugin; `callback_url` → `resumeUrl`; `Idempotency-Key` = `idempotencyKey`) |
| `ask_user` | Ask the user | Ask a question with an `answerSchema` (`text`, `single`, `multi`, `number`). One question per request: do not send multi-field forms; if you need several answers, send a separate `ask_user` for each field. Optional markdown `detail` (≤8000 chars) renders under the headline. | same ingest, `kind: "question"` |
| `get_decision` | Get decision | Read the current status of a request without waiting (`pending`, `answered`, `declined`, `cancelled`, `expired`). Returns `editedArgs` when the reviewer amended the action. | `GET /api/v1/approvals/:id` |
| `list_pending` | List pending requests | Requests created with this key that still await a human (human-decided `failed_resume` rows are excluded; read them with `get_decision`). | `GET /api/v1/approvals?status=pending` (M0) |
| `cancel` | Cancel request | Withdraw an open request. | `POST /api/v1/approvals/:id/cancel` (M0 requester cancel) |

There is **no decide tool**. Requester credentials can request, read and cancel only; decisions come from a signed-in human on web or mobile.

Rules the server enforces:

- `question` (and the `ask_user` `prompt` headline) is one sentence, at most 160 characters, ending with `?` (hitl-spec 3.1/3.3). Detail goes in `context` (`request_approval`'s only markdown body field), or in `ask_user`'s optional markdown `detail` (at most 8000 characters), which renders under the headline. `ask_user` also accepts `context` for compatibility, but prefer `detail`: `context` is appended last, after the option bullets.
- Deadline is a date and time in ISO 8601 format (e.g. `2026-12-31T17:00:00Z`), must be in the future, and at most **30 days** out; the default is **24 hours**. A past or over-cap deadline is refused with an `invalid_request` tool error. Expiry, cancel and pending are never approval. A replay of the same `idempotencyKey` reports the deadline stored on create, never a recomputed one. When no `deadline` is sent, HITLy stores, in order: the matched rule's service-level agreement (SLA), then the project's default timeout, then the 24 h default; an explicit `deadline` is never clamped down to the project's timeout.
- Projects can be `live`, `paused` or `archived`. Creates (`request_approval`, `ask_user`) on a `paused` or `archived` project, and `cancel`/resume-retry on an `archived` one, are refused by the host with HTTP `409`: the tool error message is exactly `project paused` / `project archived` (the REST bodies are `{ "error": "project paused", "code": "project_paused" }` and `{ "error": "project archived", "code": "project_archived" }`). Reads (`get_decision`, `list_pending`) keep working, and reviewers can still decide while a project is paused.
- `requestId` must match `[A-Za-z0-9_-]{1,64}` (no `.`, `..` or `/`).
- A host read that claims `decision: "edit"` without `editedArgs` fails closed: `get_decision` reports `declined`, never an approval.
- JSON-RPC bodies over 1 MiB are refused with `413`.
- `callback_url` and links must be `https`. The server never fetches links.
- Caller-supplied `decision`, `editedArgs`, `projectId`, `plugin`, `resumeUrl` or any other extra tool field never reaches the host ingest; `plugin`, `resumeUrl` and `allowedActions` are server-controlled.
- `argsHash` = `b64url(SHA-256(JCS(action.args)))` over the original args. The stored request never changes; a reviewer amendment arrives only as `editedArgs` in the decision, and the bot must act on `editedArgs` when present.
- Poll `get_decision` politely (every 30–60 s while pending, backing off) if you cannot take callbacks. The callback is a hint; `get_decision` is the source of truth.
- Tool annotations tell a client which calls are safe to make unattended: `get_decision` and `list_pending` are declared `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`, so a polling client needs no per-call confirmation; `request_approval` and `ask_user` are declared non-read-only (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`) and declare `openWorldHint: true` because they reach people outside the client; `cancel` is declared destructive (`destructiveHint: true`) with `openWorldHint: false`. Every tool also advertises a human-readable `annotations.title` (and the matching top-level `title`): Request approval, Ask the user, Get decision, List pending requests, Cancel request.

## Client setup

Replace `<mcp-host>` with the MCP server host and `<your-project-api-key>` with a HITLy **project API key** (open your project in the HITLy web app and copy or create one in the project's settings).

**Grok Bot (HTTP plugin):** Streamable HTTP entry, and the agent passes its own agent webhook URL as `callback_url` so it is woken on decision:

```json
{ "mcpServers": { "hitly": {
    "url": "https://<mcp-host>/mcp",
    "headers": { "Authorization": "Bearer <your-project-api-key>" }
} } }
```

**Claude Desktop** (`claude_desktop_config.json`, via `mcp-remote`; newer builds can use `url` + `headers` directly like Cursor):

```json
{ "mcpServers": { "hitly": {
    "command": "npx",
    "args": ["-y", "mcp-remote", "https://<mcp-host>/mcp", "--header", "Authorization: Bearer <your-project-api-key>"]
} } }
```

**Claude Code:** `claude mcp add --transport http hitly https://<mcp-host>/mcp --header "Authorization: Bearer <your-project-api-key>"`

**Cursor** (`.cursor/mcp.json`): same `url` + `headers` form as Grok Bot above.

## Protocol flow

JSON-RPC over Streamable HTTP at `/mcp`: `initialize` (POST `protocolVersion`, `capabilities`, `clientInfo`; the server answers with capabilities and `instructions`) -> `tools/list` -> `tools/call`, one POST per call. The server is **stateless**: it issues no `Mcp-Session-Id` and keeps no session between calls; every POST carries the full JSON-RPC body and the `Authorization` header, and a restart loses nothing. Responses are `application/json`; there is no server-initiated SSE stream (a GET with `text/event-stream` gets `405`), so clients take callbacks or poll.

**Async-first:** create never blocks - `request_approval`/`ask_user` return `requestId` + `state: "pending"` immediately; carry on, then react to the callback or poll `get_decision` (30-60 s, backing off) until the deadline. Retry the same `idempotencyKey` to get the same request back (`replayed: true`), never a second ask.

## Auth

`Authorization: Bearer hitly_… — a HITLy **HTTP-plugin project API key**, forwarded to the host for every call. Missing or malformed keys get `401` with `WWW-Authenticate: Bearer`. OAuth 2.1 replaces key paste in M3.

## Callbacks

`request_approval` and `ask_user` take optional `callback_url` (https) and `cb_auth_token` (16–512 chars). HITLy POSTs the outcome to `callback_url` with `content-type: application/json` and, when `cb_auth_token` was given, `Authorization: Bearer <cb_auth_token>` (the token is never echoed back). When the project has a webhook signing secret, delivery also carries `x-hitly-timestamp` (unix seconds), `x-hitly-signature` (hex HMAC-SHA256 over `"<timestamp>.<raw body>"`), `x-hitly-event-id` (stable across retries; dedupe on it) and `x-hitly-key-id`; otherwise only `x-hitly-event-id`. **Redirects are not followed** — a 3xx fails the delivery.

The body is the HTTP-plugin decided/answered event: `event_id`, `type` (`decided`, or `answered` for an `ask_user` answer), `request_id`, `occurred_at`, `state`, `decision`, `answer` (the reviewer's typed `ask_user` answer as an object `{ kind, value }` - e.g. `{"kind": "single", "value": "blue"}` - exactly as the host stored it; the key is OMITTED when there is no typed answer, never sent as `answer: null`), `reason`, `argsHash`, `editedArgs` (reviewer amendments — act on these), `response` (plain text reply), `metadata`, `idempotency_key`, `decisionDetail` (`outcome`, `reason`, `decidedBy`, `client`).

The same outcome in spec form is what `get_decision` returns: a `hitl/response/v0` object (hitl-spec section 4) with `spec`, `requestId`, `status` (`answered` | `declined` | `cancelled` | `expired`), `value` (the decision value: `"approve"`, `"reject"`, or the reply text; the typed `ask_user` answer arrives as `answer` `{ kind, value }`), `argsHash`, `activity`. `reason`, `decidedBy` and `decidedAt` pass through when the host reports them at the top level of its read; HITLy reports the reviewer's identity and reason on the callback `decisionDetail` and the REST `hitl` view. A decided response carries either `answer` (a typed `ask_user` reply) or the decision fields (`value` etc.), never both.

The callback is a **hint**; `get_decision` is the source of truth. If you don't pass `callback_url`, HITLy makes **no callback to you** (no `resumeUrl` is stored and the create is not refused — `HITLY_MCP_PUBLIC_URL` is never used as a sink); the agent learns the decision with `get_decision`. An operator can separately opt a *registered* callback in to receive decisions for such asks (Project settings → Callbacks); that is never a callback to the bot. Example: a Grok Bot agent passes its own agent webhook URL as `callback_url` (e.g. `https://example.com/hooks/hitly`) and a secret only it knows as `cb_auth_token`. `cb_auth_token` requires the host to advertise the `cb_auth_token` capability; the tool refuses with a clear error otherwise.

**Registered callbacks — no per-request secret.** When the operator has registered that URL once under **Project settings → Callbacks** (URL + shared secret + an auth mode), the agent passes only `callback_url`: HITLy matches the URL **exactly** (scheme, host, port, path, query) against the project's registry at delivery time and authenticates from the registration. The three modes and the headers they add are `Bearer token` → `Authorization: Bearer <secret>`; `Standard Webhooks` → `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256 of "<webhook-id>.<timestamp>.<body>">`; `GitHub X-Hub-Signature-256` → `x-hub-signature-256: sha256=<hex HMAC-SHA256 of the raw body>`. The `x-hitly-*` set above is always sent **alongside** them, never instead, and `webhook-id` equals `x-hitly-event-id` so dedupe stays single-valued. This needs no `cb_auth_token` and no host capability, and the secret never travels with the ask — an agent that cannot be trusted with the secret can still use a registered URL. A `cb_auth_token` on a registered URL keeps the `Authorization` header (per-request wins); an **unregistered** URL is delivered exactly as before, so it still needs `cb_auth_token` to arrive authenticated. See `apps/web/content/integrations/http.mdx` for receiver-side verification.

## Worked examples

`request_approval` call:

```json
{ "name": "request_approval", "arguments": {
    "idempotencyKey": "refund-1842-40gbp",
    "question": "Send the refund of £40 to order 1842?",
    "action": { "name": "send-refund", "args": { "orderId": "1842", "amount": 40 } },
    "risk": "high",
    "callback_url": "https://example.com/hooks/hitly",
    "cb_auth_token": "<your-callback-token>"
} }
```

-> immediate response: `{ "requestId": "apr_…", "state": "pending", "replayed": false, "argsHash": "…", "deadline": "2026-11-11T09:00:00.000Z", "callback": true, "reviewUrl": "…/inbox/apr_…" }`.

If the operator has registered `https://example.com/hooks/hitly` under **Project settings → Callbacks**, omit `cb_auth_token` from that call entirely: the same ask comes back identical, and the delivery is authenticated from the registration.

`ask_user` call (one question per request):

```json
{ "name": "ask_user", "arguments": {
    "idempotencyKey": "refund-1842-colour",
    "prompt": "Which colour should we ship as the replacement?",
    "detail": "The customer returned a **blue** mug; we have blue, green and red left.",
    "answerSchema": { "type": "single", "options": ["blue", "green", "red"] }
} }
```

-> the same pending shape (no `argsHash`).

`get_decision` call `{ "requestId": "apr_…" }` ->

```json
{ "spec": "hitl/response/v0", "requestId": "apr_…", "status": "answered",
  "answer": { "kind": "single", "value": "blue" },
  "argsHash": "…",
  "activity": { "presentedAt": "2026-11-10T09:58:00.000Z", "items": [] } }
```

`status` is `pending` | `answered` | `declined` | `cancelled` | `expired`. `editedArgs` (full merged args) appears when the reviewer amended the action - act on those, not the original args. `callbackDelivery: "failed"` appears when the callback POST failed; `get_decision` remains the source of truth.

`list_pending` call `{ "projectId": "prj_…" }` -> `{ "items": [ { "id", "requestId", "kind", "question", "createdAt", "deadline" } ], "nextCursor": null }` (`requestId` mirrors `id` and is the handle `get_decision`/`cancel` take); pass `nextCursor` back as `cursor` to page.

## Origin, Host and rate limiting

- **Origin** (MCP spec MUST): a request to `/mcp` with no `Origin` header (server-to-server) is allowed. A present `Origin` must be a loopback origin while the server is bound to loopback, be on the allowlist, or equal the `HITLY_MCP_PUBLIC_URL` origin. The allowlist always includes the connector browser origins (`https://chatgpt.com`, `https://claude.ai`, `https://claude.com`, `https://grok.com`) and `HITLY_MCP_ALLOWED_ORIGINS` adds to it. Anything else (e.g. `https://evil.example`) is refused with `403` before the credential is considered.
- **CORS:** `OPTIONS /mcp` from an allowed origin answers `204` with the preflight a browser connector client needs (`POST, OPTIONS`; `Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id`; `WWW-Authenticate` exposed so the OAuth challenge on the `401` is readable), and `POST` responses to an allowed origin — the `401` challenge included — echo the same CORS headers with `WWW-Authenticate` and `Mcp-Session-Id` exposed, plus `Vary: Origin`. Only the exact allowed origin is ever echoed — never the raw header, never a wildcard, never `Access-Control-Allow-Credentials` (the credential is the `Authorization` header) — and matching is exact: suffix, subdomain, wrong-scheme or wrong-port lookalikes (`https://www.chatgpt.com`, `http://chatgpt.com`, …) get the same `403` as a foreign origin, with no CORS headers.
- **Host** while bound to loopback: the `Host` header must name a loopback host (`127.0.0.1`, `localhost`, `::1`); other hosts get `403` (DNS-rebinding defence). The check is skipped when `HITLY_MCP_HOST` binds a public interface.
- **Rate limit:** each API key gets `HITLY_MCP_RATE_LIMIT` requests per `HITLY_MCP_RATE_LIMIT_WINDOW_MS` (default 120 per 60 s). Over the budget, `/mcp` answers `429` with `Retry-After` (seconds). Unauthenticated 401s consume no key budget. Set `HITLY_MCP_RATE_LIMIT=0` to disable (not recommended in public).

## Logging

Logs are JSON lines with only `event`, `tool`, `requestId`, `status`, `latencyMs`, `clientId` (a truncated SHA-256 of the key) and `port`. Questions, prompts, detail, context, args, reasons, answers, callback URLs, tokens and host error text are never logged.

## Run

```sh
yarn workspace @hitly/mcp start
```

| Env | Default | Meaning |
| --- | --- | --- |
| `HITLY_MCP_HOST` | `127.0.0.1` | Listen address. Set to the interface the reverse proxy reaches. |
| `HITLY_MCP_PORT` | `3006` | Listen port. The proxy for `mcp.hitly.net` targets this configurable `host:port`. |
| `HITLY_API_URL` | `https://cloud.hitly.net` | HITLy host the server calls. |
| `HITLY_APP_URL` | `HITLY_API_URL` | Base for `reviewUrl` (`/inbox/:id`). |
| `HITLY_MCP_PUBLIC_URL` | unset | Public origin of this server. Its origin is always allowed on `/mcp`. Never used as a callback sink: requests without `callback_url` store no `resumeUrl` and HITLy makes no callback to you (confirm with `get_decision`). |
| `HITLY_MCP_ALLOWED_ORIGINS` | connector origins | Comma-separated http(s) origins (no path) *additionally* allowed on `/mcp`, e.g. `https://bot.example,http://localhost:8080`. The connector browser origins (`https://chatgpt.com`, `https://claude.ai`, `https://claude.com`, `https://grok.com`) are always allowed and cannot be dropped. |
| `HITLY_MCP_RATE_LIMIT` | `120` | Requests per key per window; `0` disables. |
| `HITLY_MCP_RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window in milliseconds. |
| `HITLY_MCP_HSTS` | `max-age=300` | `Strict-Transport-Security` on every response. `off`/`0`/`false`/`none`/empty send no HSTS header (plain-HTTP self-host); any other value is sent verbatim. Read at startup, unlike the Next apps' build-time `HITLY_HSTS`. The enforced CSP (`default-src 'none'; frame-ancestors 'none'`) and `X-Content-Type-Options: nosniff` are always on. |
| `HITLY_OPENAI_APPS_CHALLENGE_TOKEN` | unset | Domain-verification token OpenAI shows when this connector is submitted to the ChatGPT Apps directory. Served verbatim by `GET /.well-known/openai-apps-challenge` (`text/plain`, unauthenticated); unset means that route answers `404`. Read at startup, like the rest of the MCP config. The web app reads the *same* variable name at request time, so one secret covers `hitly.net` and `mcp.hitly.net`. |
| `HITLY_HOST_CAPABILITIES` | empty | Comma list of host features to use once they ship: `cb_auth_token` (M0h Bearer callbacks), `expires_at` (M0 honours the deadline). |

`GET /healthz` returns `{"status":"ok"}`. `GET /.well-known/oauth-protected-resource` serves the RFC 9728 metadata when `HITLY_MCP_PUBLIC_URL` is set, and `GET /.well-known/openai-apps-challenge` serves the OpenAI directory challenge token (`404` when `HITLY_OPENAI_APPS_CHALLENGE_TOKEN` is unset) — both public, like the brand imagery. The server is stateless: create-once lives on the host, so restarts lose nothing.

## Depends on M0 / M0h

The adapter (`src/host-client.ts`) already targets the endpoints below; tests marked `[M0]` / `[M0h]` run against a fake host with that shape.

- **M0:** key-scoped pending list; requester cancel with a project key; `hitl/response/v0` fields on API-key reads (`reason`, `decidedBy`, `decidedAt`, `argsHash`, `editedArgs`, `answer`, `activity`); replay of closed requests; host honouring `expiresAt` (today the project SLA sets expiry).
- **M0h:** `cb_auth_token` Bearer on callbacks (refused until `HITLY_HOST_CAPABILITIES=cb_auth_token`), HMAC, lifecycle events, typed answers for `ask_user`.
