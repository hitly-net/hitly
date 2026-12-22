import {
  allowedActionsFor,
  type AnswerSchema,
  type ApprovalAttachment,
  type ApprovalEnvelope,
  type ConnectionCredentials,
  type DecisionPayload,
  type ExternalLink,
  type HitlyPlugin,
  type OriginRef,
  type ResumeResponse,
  originResumeError,
  parseAnswerSchema,
} from '@hitly/core'
import { deliverHttpCallback, resolveSigningKey } from './deliver.ts'
import { matchRegisteredCallback, selectRegisteredCallbacksForDecisionFanout } from './callback-auth.ts'
import {
  buildDecidedBody,
  buildLifecycleBody,
  eventIdFor,
  isLifecycleEventType,
  parseLifecycleEvents,
  readLifecycleEvents,
  type LifecycleEventType,
} from './events.ts'
import { CB_AUTH_TOKEN_KEY, readCbAuthToken, redactSecrets } from './secrets.ts'

export {
  buildSignatureHeaders,
  HEADER_EVENT_ID,
  HEADER_KEY_ID,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  isSigningKeyUsable,
  pickActiveSigningKey,
  signBody,
  type SigningKeyEntry,
  TIMESTAMP_MAX_SKEW_SECONDS,
  verifyHttpSignature,
  webhookKeyId,
} from './sign.ts'
export {
  buildDecidedBody,
  buildLifecycleBody,
  EVENT_DECIDED,
  deterministicEventId,
  LIFECYCLE_EVENTS,
  newEventId,
  parseLifecycleEvents,
  type HttpCallbackEventType,
  type LifecycleEventType,
} from './events.ts'
export { deliverHttpCallback, DEFAULT_BACKOFF_MS, resolveSigningKey, resolveSigningSecret } from './deliver.ts'
export {
  buildHubSignatureHeaders,
  buildRegisteredCallbackHeaders,
  buildStandardWebhookHeaders,
  CALLBACK_AUTH_MODES,
  type CallbackAuthMode,
  HEADER_HUB_SIGNATURE_256,
  HEADER_WEBHOOK_ID,
  HEADER_WEBHOOK_SIGNATURE,
  HEADER_WEBHOOK_TIMESTAMP,
  hubSignature256,
  isCallbackAuthMode,
  matchRegisteredCallback,
  normalizeCallbackUrl,
  parseRegisteredCallbacks,
  selectRegisteredCallbacksForDecisionFanout,
  type RegisteredCallback,
  type RegisteredCallbackAuthHeaders,
  STANDARD_WEBHOOKS_MIN_KEY_BYTES,
  STANDARD_WEBHOOKS_SECRET_PREFIX,
  STANDARD_WEBHOOKS_SIGNATURE_VERSION,
  standardWebhookKeyBytes,
  standardWebhookSignature,
  verifyHubSignature256,
  verifyStandardWebhookSignature,
} from './callback-auth.ts'
export { CB_AUTH_TOKEN_KEY, containsSecretValue, readCbAuthToken, redactSecrets, SECRET_HANDLE_KEYS } from './secrets.ts'

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function externalLinkList(value: unknown): ExternalLink[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: ExternalLink[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ url: item.trim() })
    } else if (item && typeof item === 'object') {
      const record = asRecord(item)
      const url = optionalString(record.url)
      if (url) {
        const label = optionalString(record.label)
        const ref = optionalString(record.ref)
        const link: ExternalLink = { url }
        if (label) link.label = label
        if (ref) link.ref = ref
        if (record.mustOpen === true) link.mustOpen = true
        out.push(link)
      }
    }
  }
  return out.length > 0 ? out : undefined
}

function attachmentList(value: unknown): ApprovalAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: ApprovalAttachment[] = []
  for (const item of value) {
    const record = asRecord(item)
    const name = optionalString(record.name)
    if (!name) continue
    const file: ApprovalAttachment = { name }
    const url = optionalString(record.url)
    if (url) file.url = url
    const contentType = optionalString(record.contentType)
    if (contentType) file.contentType = contentType
    const ref = optionalString(record.ref)
    if (ref) file.ref = ref
    if (record.mustOpen === true) file.mustOpen = true
    out.push(file)
  }
  return out.length > 0 ? out : undefined
}

/**
 * reasonRequired (hitl-spec 3.6): answer values that need a reason. A malformed
 * value is refused rather than silently dropped (spec 7). An explicit [] stays []:
 * that opts out of the reason prompt (the binary default ["reject"] from
 * resolveReasonRequired only applies when the field is absent). Absent/null stay
 * undefined so the binary-shaped default still applies in @hitly/core.
 */
function reasonRequiredList(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error('reasonRequired must be an array of non-empty answer values')
  }
  const out: string[] = []
  for (const item of value) {
    const entry = (item as string).trim()
    if (!out.includes(entry)) out.push(entry)
  }
  return out
}

export type HttpDecisionPayload = DecisionPayload & {
  /** Typed ask_user answer; travels only in the callback / decision payload. */
  answer?: unknown
  argsHash?: string
  decidedBy?: string
  client?: string
}

/**
 * http plugin: caller supplies resumeUrl — or none at all.
 * With a resumeUrl, resume POSTs decision JSON (+ optional Bearer / HMAC /
 * lifecycle). Default remains a single final-decision POST so n8n Wait
 * ($execution.resumeUrl) keeps working.
 *
 * Without a resumeUrl (created without callback_url) HITLy makes NO callback
 * to the requester: ingest stores no resumeUrl, and with nothing opted in
 * resume() delivers nothing — zero outbound calls, the decision stays
 * decided/answered, never failed_resume. The one exception is explicit
 * operator opt-in: a registered callback with receiveDecisionsWithoutCallbackUrl
 * receives the decision (fan-out, each entry signed with its own secret).
 * HITLy never guesses a target and never falls back to the request host or
 * the browser origin.
 *
 * Optional ingest fields (M0h):
 * - cb_auth_token / cbAuthToken: stored on resumeHandle (tenant-encrypted with origin),
 *   sent as Authorization Bearer, never echoed in resumeData / metadata / logs.
 * - lifecycleEvents: opt-in list among presented|opened|cancelled|expired.
 *
 * Registered callbacks (issue #222): when resumeUrl exactly matches a callback the
 * operator registered in Project settings → Callbacks, delivery is authenticated
 * with that callback's scheme (Bearer, Standard Webhooks, or X-Hub-Signature-256)
 * and no per-request secret is needed. The secret lives on the project credentials
 * bag and reaches this plugin through the `credentials` argument, so resolution is
 * purely delivery-time. An unmatched URL behaves exactly as before.
 *
 * The stored create-once request is never mutated; editedArgs travel only in the
 * decision/response payload.
 */
export const httpPlugin: HitlyPlugin = {
  id: 'http',
  ingest(raw: unknown): ApprovalEnvelope & { origin: OriginRef } {
    const body = (raw ?? {}) as Record<string, unknown>
    // Optional: created without callback_url => no resumeUrl is stored, so the
    // requester receives no callback. resume() may still fan the decision out
    // to registered callbacks the operator explicitly opted in — nothing else.
    const resumeUrl = optionalString(body.resumeUrl)
    const executionId = optionalString(body.executionId)
    const runId = optionalString(body.runId) ?? executionId ?? ''
    if (!runId) throw new Error('HTTP ingest requires runId or executionId')
    const workflowId = optionalString(body.workflowId)
    const workflowName = optionalString(body.workflowName)
    const args = asRecord(body.args)
    // The metadata bag is caller-supplied: strip any credential-shaped keys so
    // a cb_auth_token smuggled inside metadata can never be stored or projected.
    const metadata = redactSecrets(asRecord(body.metadata))
    const pageId = optionalString(metadata.pageId) ?? optionalString(args.pageId)

    const allowedActionsPartial =
      body.allowedActions && typeof body.allowedActions === 'object'
        ? (body.allowedActions as Record<string, boolean>)
        : undefined
    const editableFields =
      body.editableFields && typeof body.editableFields === 'object'
        ? (body.editableFields as Record<string, Record<string, unknown>>)
        : undefined
    const editReason =
      body.editReason && typeof body.editReason === 'object' ? (body.editReason as Record<string, unknown>) : undefined
    const reasonRequired = reasonRequiredList(body.reasonRequired)

    // ask_user persistence (hitl-spec 3.3/3.4): the headline and the typed
    // answer schema survive ingest onto the envelope. A malformed schema is
    // refused, never silently dropped (spec 7). Absent stays absent: legacy
    // in-flight asks keep the free-text "Response" fallback in the inbox.
    const prompt = optionalString(body.prompt)
    // Explicit caller deadline (hitl-spec 3.3): persists onto the envelope so
    // applyRules honours it (an absent value means "host default rules").
    const expiresAt = optionalString(body.expiresAt)
    const parsedAnswerSchema = parseAnswerSchema(body.answerSchema)
    if (!parsedAnswerSchema.ok) throw new Error(parsedAnswerSchema.error)
    const answerSchema: AnswerSchema | undefined = parsedAnswerSchema.schema
    // binary is the request_approval approve/reject shape, never an ask_user
    // answer type: MCP ask_user refuses it the same way, so HTTP ingest must
    // not smuggle it past the widget rules. Refused here, nothing is created.
    if (body.actionName === 'ask_user' && answerSchema?.type === 'binary') {
      throw new Error(
        'answerSchema.type must be one of: text, single, multi, number (legacy aliases free_text, single_choice, multi_choice are accepted)',
      )
    }

    const cbAuthToken = optionalString(body.cb_auth_token) ?? optionalString(body.cbAuthToken)
    const lifecycleEvents = parseLifecycleEvents(body.lifecycleEvents ?? body.lifecycle_events)

    const resumeHandle: Record<string, unknown> = { metadata }
    if (resumeUrl) resumeHandle.resumeUrl = resumeUrl
    if (cbAuthToken) resumeHandle[CB_AUTH_TOKEN_KEY] = cbAuthToken
    if (lifecycleEvents.length > 0) resumeHandle.lifecycleEvents = lifecycleEvents
    const idempotencyKey = optionalString(body.idempotencyKey) ?? optionalString(body.idempotency_key)
    if (idempotencyKey) resumeHandle.idempotencyKey = idempotencyKey

    return {
      action: {
        name: String(body.actionName ?? 'http-callback'),
        args,
      },
      allowedActions: allowedActionsFor(allowedActionsPartial ?? { accept: true, reject: true }),
      contextMarkdown: typeof body.contextMarkdown === 'string' ? body.contextMarkdown : undefined,
      externalUrls: externalLinkList(body.externalUrls),
      attachments: attachmentList(body.attachments),
      ...(reasonRequired ? { reasonRequired } : {}),
      ...(prompt ? { prompt } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(answerSchema ? { answerSchema } : {}),
      // The requester-visible headline of a request_approval (hitl-spec
      // section-12 extension namespace): survives ingest so key-scoped
      // pending lists can show WHICH question is open, not just that one is.
      ...(typeof body.question === 'string' && body.question.trim()
        ? { _meta: { 'net.hitly/question': body.question.trim() } }
        : {}),
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      editableFields: editableFields as any,
      editReason: editReason as any,
      origin: {
        plugin: 'http',
        projectId: String(body.projectId ?? ''),
        runId,
        resumeHandle,
        details: Object.fromEntries(
          Object.entries({
            executionId,
            workflowId,
            workflowName,
            pageId,
          }).filter((entry): entry is [string, string] => Boolean(entry[1])),
        ),
      },
    }
  },
  async resume(
    origin: OriginRef,
    payload: DecisionPayload,
    credentials?: ConnectionCredentials,
  ): Promise<ResumeResponse | void> {
    const handle = origin.resumeHandle
    const resumeUrl = String(handle.resumeUrl ?? '')
    // a request created WITHOUT a callback_url stores no resumeUrl.
    // Previously that meant no delivery at all. Now the decision fans out to
    // every registered callback the operator explicitly opted in
    // (receiveDecisionsWithoutCallbackUrl). An empty selection keeps the old
    // behavior: zero outbound calls, never a fallback to the request host or
    // the browser origin.
    const fanout = resumeUrl ? [] : selectRegisteredCallbacksForDecisionFanout(credentials)
    if (!resumeUrl && fanout.length === 0) {
      // Created without callback_url and nothing opted in: HITLy attempts NO
      // callback - no POST, no auth, no HMAC. Returning void means no resume
      // error: the decision stays decided/answered, never failed_resume.
      return undefined
    }
    if (!resumeUrl && payload.decision === 'ignore') {
      // An ignored ask was never answered: there is no decision to deliver,
      // so even opted-in registered callbacks receive nothing.
      return undefined
    }
    const approvalId = optionalString(handle.approvalId)
    // Logical key mirrors buildDecidedBody's type derivation: an ask_user answer
    // and the final decision are distinct logical deliveries of one approval.
    const logicalKey = (payload as HttpDecisionPayload).answer !== undefined ? 'answered' : 'decided'
    const eventId = eventIdFor(handle, logicalKey)
    const body = buildDecidedBody({
      eventId,
      origin,
      payload: payload as HttpDecisionPayload,
      approvalId,
    })
    const rawBody = JSON.stringify(body)
    const signing = resolveSigningKey(credentials as Record<string, unknown> | undefined)
    if (resumeUrl) {
      const registered = matchRegisteredCallback(credentials as Record<string, unknown> | undefined, resumeUrl)
      const result = await deliverHttpCallback({
        resumeUrl,
        rawBody,
        eventId,
        cbAuthToken: readCbAuthToken(handle),
        signingSecret: signing?.secret,
        signingKeyId: signing?.keyId,
        callbackAuth: registered ? { authMode: registered.authMode, secret: registered.secret } : undefined,
      })
      result.response.resumeData = redactSecrets(result.response.resumeData)
      return result.response
    }
    // No callback_url: deliver the one decision to every opted-in registered
    // callback, each authenticated solely by that entry's own mode and secret.
    // cb_auth_token belongs to the requester's callback_url — there is no
    // requester here, so the token never rides along. Attempt all
    // independently so one unreachable receiver does not skip the others.
    const settled = await Promise.all(
      fanout.map((entry) =>
        deliverHttpCallback({
          resumeUrl: entry.url,
          rawBody,
          eventId,
          signingSecret: signing?.secret,
          signingKeyId: signing?.keyId,
          callbackAuth: { authMode: entry.authMode, secret: entry.secret },
        }).then(
          (result) => ({ result } as const),
          (error: unknown) => ({ error } as const),
        ),
      ),
    )
    // Fail-closed refusals (SSRF, redirects) propagate — like the callback_url
    // path — but only after EVERY receiver has been attempted.
    const rejected = settled.find((entry): entry is { error: unknown } => 'error' in entry)
    if (rejected) throw rejected.error
    const results = settled.map((entry) => (entry as { result: Awaited<ReturnType<typeof deliverHttpCallback>> }).result)
    for (const result of results) result.response.resumeData = redactSecrets(result.response.resumeData)
    // Surface any failed delivery (drives failed_resume) so operators learn a
    // receiver rejected the decision; otherwise report the first success.
    const failed = results.find((result) => originResumeError(result.response) !== null)
    return (failed ?? results[0]).response
  },
  async healthcheck(_credentials: ConnectionCredentials): Promise<'ok' | 'error'> {
    return 'ok'
  },
}

/**
 * Deliver an opt-in lifecycle callback (presented|opened|cancelled|expired).
 * No-ops when the request did not opt in. Reuses destination checks + auth/HMAC/retries.
 */
export async function deliverHttpLifecycleEvent(args: {
  origin: OriginRef
  type: LifecycleEventType | string
  credentials?: ConnectionCredentials
  approvalId?: string
  occurredAt?: string
  state?: string
  /** Extra delivery context merged over the handle metadata for this event. */
  extraMetadata?: Record<string, unknown>
}): Promise<ResumeResponse | null> {
  if (!isLifecycleEventType(args.type)) return null
  const enabled = readLifecycleEvents(args.origin.resumeHandle)
  if (!enabled.includes(args.type)) return null

  const resumeUrl = String(args.origin.resumeHandle.resumeUrl ?? '')
  if (!resumeUrl) return null
  const approvalId = args.approvalId ?? optionalString(args.origin.resumeHandle.approvalId)
  const eventId = eventIdFor(args.origin.resumeHandle, args.type)
  const metadata = asRecord(args.origin.resumeHandle.metadata)
  const body = buildLifecycleBody({
    eventId,
    type: args.type,
    approvalId,
    occurredAt: args.occurredAt,
    metadata,
    extraMetadata: args.extraMetadata,
    state: args.state,
  })
  const rawBody = JSON.stringify(body)
  const signing = resolveSigningKey(args.credentials as Record<string, unknown> | undefined)
  const registered = matchRegisteredCallback(args.credentials as Record<string, unknown> | undefined, resumeUrl)
  const result = await deliverHttpCallback({
    resumeUrl,
    rawBody,
    eventId,
    cbAuthToken: readCbAuthToken(args.origin.resumeHandle),
    signingSecret: signing?.secret,
    signingKeyId: signing?.keyId,
    callbackAuth: registered ? { authMode: registered.authMode, secret: registered.secret } : undefined,
  })
  result.response.resumeData = redactSecrets(result.response.resumeData)
  return result.response
}

export default httpPlugin
