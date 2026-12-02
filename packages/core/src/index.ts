import type { AnswerSchema } from './answer-schema.ts'

export const PLUGIN_IDS = ['mastra', 'http', 'langgraph', 'temporal', 'hermes', 'openshell', 'mastra-factory'] as const

export type PluginId = (typeof PLUGIN_IDS)[number]

/**
 * Plugins offered as a choice when creating a project. Every id in PLUGIN_IDS
 * stays valid, so existing projects and approvals keep loading and displaying.
 * OpenShell is no longer listed as an integration.
 */
export const LISTED_PLUGIN_IDS = ['mastra', 'http', 'langgraph', 'temporal', 'hermes', 'mastra-factory'] as const satisfies readonly PluginId[]

export type ListedPluginId = (typeof LISTED_PLUGIN_IDS)[number]

export const DECISIONS = ['accept', 'reject', 'edit', 'respond', 'ignore', 'cancel'] as const

export type Decision = (typeof DECISIONS)[number]

export type ApprovalStatus = 'pending' | 'decided' | 'expired' | 'failed_resume' | 'cancelled'

export const OPEN_APPROVAL_STATUSES = ['pending', 'failed_resume'] as const
export type OpenApprovalStatus = (typeof OPEN_APPROVAL_STATUSES)[number]

export const CLOSED_APPROVAL_STATUSES = ['decided', 'expired', 'cancelled'] as const
export type ClosedApprovalStatus = (typeof CLOSED_APPROVAL_STATUSES)[number]

/**
 * The ONE definition of "awaiting a human" shared by every pending surface:
 * MCP list_pending, the web pending inbox, the mobile pending inbox, and all
 * pending counts/badges. A `failed_resume` row already carries a human
 * decision (only its resume delivery failed), so it is deliberately NOT here.
 * Its delivery failure stays visible via get_decision (callbackDelivery:
 * 'failed') and the operator REST status, never via a pending list or count.
 */
export const AWAITING_HUMAN_APPROVAL_STATUSES = ['pending'] as const
export type AwaitingHumanApprovalStatus = (typeof AWAITING_HUMAN_APPROVAL_STATUSES)[number]

export function isAwaitingHumanApprovalStatus(status: string): status is AwaitingHumanApprovalStatus {
  return (AWAITING_HUMAN_APPROVAL_STATUSES as readonly string[]).includes(status)
}

export function isOpenApprovalStatus(status: string): status is OpenApprovalStatus {
  return (OPEN_APPROVAL_STATUSES as readonly string[]).includes(status)
}

export function isClosedApprovalStatus(status: string): status is ClosedApprovalStatus {
  return (CLOSED_APPROVAL_STATUSES as readonly string[]).includes(status)
}

export const WORKSPACE_ROLES = ['owner', 'admin', 'member'] as const

export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number]

export const PROJECT_ROLES = ['admin', 'user', 'reader'] as const

export type ProjectRole = (typeof PROJECT_ROLES)[number]

/** Operational lifecycle of a project. Default for new and existing rows is `live`. */
export const PROJECT_STATUSES = ['live', 'paused', 'archived'] as const

export type ProjectStatus = (typeof PROJECT_STATUSES)[number]

export const CHANNEL_TYPES = ['email', 'slack', 'telegram'] as const

export type ChannelType = (typeof CHANNEL_TYPES)[number]

export interface ActionRequest {
  name: string
  args: Record<string, unknown>
}

export type AllowedActions = Record<Decision, boolean>

export const DEFAULT_ALLOWED_ACTIONS: AllowedActions = {
  accept: true,
  reject: true,
  edit: false,
  respond: false,
  ignore: false,
  cancel: false,
}

export interface ApprovalAttachment {
  name: string
  url?: string
  contentType?: string
  /** Gating key, unique within the request (hitl-spec 3.7). Derived from name+url when absent. */
  ref?: string
  /** Answer controls stay disabled until this item is opened (hitl-spec 3.7). */
  mustOpen?: boolean
}

export interface ExternalLink {
  url: string
  label?: string
  /** Gating key, unique within the request (hitl-spec 3.7). Derived from the url when absent. */
  ref?: string
  /** Answer controls stay disabled until this item is opened (hitl-spec 3.7). */
  mustOpen?: boolean
}

export interface EditableFieldSpec {
  type: 'string' | 'int' | 'float' | 'bool' | 'enum' | 'array'
  label?: string
  minLength?: number
  maxLength?: number
  min?: number
  max?: number
  step?: number
  options?: Array<string | { value: string; text: string }>
  items?: 'string' | 'int' | 'float'
  minItems?: number
  maxItems?: number
}

export interface EditReasonConfig {
  dropdown?: false | { required?: boolean; options?: Array<string | { value: string; text: string }>; label?: string }
  text?: false | { required?: boolean; maxLength?: number; label?: string }
}

export interface ApprovalEnvelope {
  action: ActionRequest
  allowedActions: AllowedActions
  /**
   * Answer values (decision values, e.g. `reject`) for which the reviewer must give a
   * reason (hitl-spec 3.6). Absent means: `["reject"]` for binary-shaped requests
   * (accept + reject only), no required reason otherwise. See `resolveReasonRequired`.
   */
  reasonRequired?: string[]
  contextMarkdown?: string
  /** Opaque origin bag. HTTP echoes this unchanged on accept and reject. */
  metadata?: Record<string, unknown>
  /** Reviewer links from the origin (tickets, orders, policies). Each link has a required url and optional label. */
  externalUrls?: ExternalLink[]
  /** Declared files for the reviewer. Fetch/upload is not implemented yet. */
  attachments?: ApprovalAttachment[]
  resumeSchema?: Record<string, unknown>
  expiresAt?: string
  /** Allowlist of editable action.args fields with type validation. Key = field name, value = type + rules. */
  editableFields?: Record<string, EditableFieldSpec>
  /** Edit reason capture (dropdown and/or text). Not merged into action.args. */
  editReason?: EditReasonConfig
  /**
   * Typed answer schema for ask_user (hitl-spec 3.3/3.4). Persisted at ingest;
   * the reviewer client renders the matching widget and the host re-validates
   * the submitted `answer` against THIS stored schema (spec 7). Absent means a
   * legacy ask: the inbox falls back to the single free-text "Response" box.
   */
  answerSchema?: AnswerSchema
  /** Headline question of an ask_user request (hitl-spec 3.3). */
  prompt?: string
  /** Evidence fields for audit trail (optional at ingest) */
  traceId?: string
  spanId?: string
  agentId?: string
  /** AI system identifier being governed (e.g. "refund-agent-prod") */
  systemId?: string
  /** This AI system's record in your AI inventory/registry (Layer 1), not a business object ID */
  inventoryId?: string
  policyId?: string
  policyRationale?: string
  riskTier?: string
  toolName?: string
  sensitivity?: string[]
  dataCategories?: string[]
}

export interface OriginRef {
  plugin: PluginId
  projectId: string
  runId: string
  stepId?: string
  resumeHandle: Record<string, unknown>
  /** Human-facing origin labels (agent/workflow names, ids, kind). */
  details?: Record<string, string>
  /** Evidence fields from origin (optional, persisted when present) */
  traceId?: string
  spanId?: string
  agentId?: string
  /** AI system identifier being governed (e.g. "refund-agent-prod") */
  systemId?: string
  /** This AI system's record in your AI inventory/registry (Layer 1), not a business object ID */
  inventoryId?: string
  policyId?: string
  policyRationale?: string
  riskTier?: string
  toolName?: string
}

export interface DecisionPayload {
  decision: Decision
  editedArgs?: Record<string, unknown>
  response?: string
  /**
   * The reviewer's typed answer (ask_user). Carried verbatim into the origin
   * callback (`type: 'answered'`); validated at parse time — see
   * `validateTypedAnswer`. Never silently dropped: a malformed answer is a 400.
   */
  answer?: unknown
  /**
   * The reviewer's reason (hitl-spec 4.1). Required when the chosen decision triggers
   * `reasonRequired` (3.6). Optional otherwise; the host never invents or coerces it.
   */
  reason?: string
  editReason?: string
  editReasonText?: string
}

/** Origin HTTP/result payload stored on the inbox item after resume. */
export interface ResumeResponse {
  resumeData: Record<string, unknown>
  status: number
  body: unknown
  /** Set when the origin accepted HTTP but reported the run as failed. */
  error?: string
}

export function originResumeError(response: ResumeResponse | void): string | null {
  if (!response) return null
  if (typeof response.error === 'string' && response.error.trim()) return response.error.trim()
  if (response.status < 200 || response.status >= 300) {
    return `Origin resume failed (${response.status})`
  }
  return null
}

export interface ConnectionCredentials {
  plugin: PluginId
  [key: string]: unknown
}

export interface HitlyPlugin {
  id: PluginId
  ingest(raw: unknown): ApprovalEnvelope & { origin: OriginRef }
  resume(
    origin: OriginRef,
    payload: DecisionPayload,
    credentials?: ConnectionCredentials,
  ): Promise<ResumeResponse | void>
  healthcheck(credentials: ConnectionCredentials): Promise<'ok' | 'error'>
}

export interface RuleMatch {
  actionName?: string
  workflowId?: string
  plugin?: PluginId
  args?: Record<string, string>
}

export interface RuleActions {
  slaMinutes?: number
  channelTypes?: ChannelType[]
  assigneeUserId?: string
}

export function isPluginId(value: unknown): value is PluginId {
  return typeof value === 'string' && (PLUGIN_IDS as readonly string[]).includes(value)
}

export function isListedPluginId(value: unknown): value is ListedPluginId {
  return typeof value === 'string' && (LISTED_PLUGIN_IDS as readonly string[]).includes(value)
}

export function isDecision(value: unknown): value is Decision {
  return typeof value === 'string' && (DECISIONS as readonly string[]).includes(value)
}

export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return typeof value === 'string' && (WORKSPACE_ROLES as readonly string[]).includes(value)
}

export function isProjectRole(value: unknown): value is ProjectRole {
  return typeof value === 'string' && (PROJECT_ROLES as readonly string[]).includes(value)
}

export function isProjectStatus(value: unknown): value is ProjectStatus {
  return typeof value === 'string' && (PROJECT_STATUSES as readonly string[]).includes(value)
}

export function isChannelType(value: unknown): value is ChannelType {
  return typeof value === 'string' && (CHANNEL_TYPES as readonly string[]).includes(value)
}

export function allowedActionsFor(partial?: Partial<AllowedActions>): AllowedActions {
  return { ...DEFAULT_ALLOWED_ACTIONS, ...partial }
}

export function normalizeExternalLinks(externalUrls?: string[] | ExternalLink[]): ExternalLink[] {
  if (!externalUrls || externalUrls.length === 0) return []
  return externalUrls
    .map((item) => {
      if (typeof item === 'string') {
        return { url: item.trim() }
      }
      const normalized: ExternalLink = { url: item.url.trim() }
      if (item.label?.trim()) {
        normalized.label = item.label.trim()
      }
      if (item.ref?.trim()) {
        normalized.ref = item.ref.trim()
      }
      if (item.mustOpen === true) {
        normalized.mustOpen = true
      }
      return normalized
    })
    .filter((link) => link.url)
}

export function isWorkspaceAdmin(role: WorkspaceRole): boolean {
  return role === 'owner' || role === 'admin'
}

export {
  CLOUD_PLANS,
  COMPLETED_RETENTION_DAYS,
  HOUSEKEEPING_SCHEDULES,
  OSS_ENTITLEMENTS,
  OSS_NAV_ITEMS,
  UNLIMITED_PLANS,
  WORKSPACE_PLANS,
  completedRetentionDaysForPlan,
  entitlementsForPlan,
  isUnlimitedPlan,
} from './edition.ts'
export type {
  CloudPlan,
  EditionBilling,
  EditionId,
  EditionNavItem,
  Entitlements,
  HitlyEdition,
  HousekeepingSchedule,
  ResolvedProjectApiKey,
  TenantDocument,
  UnlimitedPlan,
  WorkspacePlan,
} from './edition.ts'
export {
  ENTITLEMENT_FEATURES,
  TIER_ENTITLEMENT_SEED,
  canFromMap,
  isEntitlementFeature,
  planRank,
  seedAsMap,
  ssoFeatureForProvider,
} from './tier-entitlements.ts'
export type { EntitlementFeature, EntitlementMap } from './tier-entitlements.ts'
export { argsHash, eventHash, jcs, jcsHash, sha256B64url } from './jcs.ts'
export {
  EVIDENCE_SPEC_VERSION,
  canonicalJson,
  hashActionArgs,
  hashEvidenceContent,
  sha256Hex,
} from './evidence.ts'
export type {
  AppendReceipt,
  EvidenceActionFinal,
  EvidenceActionProposal,
  EvidenceActor,
  EvidenceActorKind,
  EvidenceAgentContext,
  EvidenceClient,
  EvidenceDelegation,
  EvidenceEvent,
  EvidenceEventType,
  EvidenceIntegrity,
  EvidenceOriginContext,
  EvidenceOversight,
  EvidencePolicyContext,
  EvidencePresented,
  EvidenceRetention,
  EvidenceSink,
  EvidenceSystemContext,
} from './evidence.ts'

export {
  TIER_LIMIT_KEYS,
  TIER_LIMIT_SEED,
  isTierLimitKey,
  buildLimitsMap,
  limitFromMap,
  withinLimit,
} from './tier-limits.ts'
export type { TierLimitKey, LimitsMap, LimitRead } from './tier-limits.ts'

export {
  PRICING_CONTACT_EMAIL,
  PRICING_CURRENCIES,
  PRICING_INTERVALS,
  PRICING_LIMITS,
  PRICING_TIERS,
  PRICING_VAT_NOTE,
  decisionsLabel,
  formatPricingAmount,
  isPurchasablePlan,
  priceDisplay,
  priceNoteFor,
  priceSuffixFor,
  pricingIntervalSuffix,
  pricingTier,
  retentionDisplayFor,
  retentionLabel,
  seatsLabel,
  stripeLookupKey,
} from './pricing.ts'
export type {
  PricingCurrency,
  PricingInterval,
  PricingLimits,
  PricingTier,
} from './pricing.ts'

export * from "./address-classify.ts"
export * from "./answer-gates.ts"
export * from "./typed-answer.ts"
export * from "./answer-schema.ts"
export * from "./reviewer-display.ts"
