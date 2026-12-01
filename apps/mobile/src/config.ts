import type { InstanceConfig } from './types'

export const CLOUD_BASE_URL = 'https://cloud.hitly.net'

export const CLOUD_LABEL = 'HITLy Cloud'

export const SCHEME = 'hitly'

export function normalizeBaseUrl(value: string) {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

export function sameOrigin(a: string, b: string) {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return normalizeBaseUrl(a) === normalizeBaseUrl(b)
  }
}

export function isCloudUrl(url: string) {
  return sameOrigin(url, CLOUD_BASE_URL)
}

/** Instance config for an explicit URL choice (label convention matches probeInstance). */
export function instanceConfigForUrl(url: string): InstanceConfig {
  const normalized = normalizeBaseUrl(url)
  if (isCloudUrl(normalized)) return { baseUrl: CLOUD_BASE_URL, label: CLOUD_LABEL }
  let label: string
  try {
    label = new URL(normalized).host
  } catch {
    label = normalized.replace(/^https?:\/\//i, '')
  }
  return { baseUrl: normalized, label }
}

export type IncomingLinkDecision =
  | { action: 'open' }
  | { action: 'login'; targetBaseUrl: string | null }
  | { action: 'mismatch'; targetBaseUrl: string }

/**
 * What to do with an incoming attention link (deep link or push).
 * The "Different instance" dialog is only for a real signed-in session:
 * while signed out there is no session to protect, so the link's instance
 * simply becomes the sign-in target.
 */
export function decideIncomingLink(args: {
  signedIn: boolean
  signedBaseUrl: string | null
  linkBaseUrl?: string
}): IncomingLinkDecision {
  if (!args.signedIn) {
    return { action: 'login', targetBaseUrl: args.linkBaseUrl || args.signedBaseUrl || null }
  }
  if (args.linkBaseUrl && args.signedBaseUrl && !sameOrigin(args.signedBaseUrl, args.linkBaseUrl)) {
    return { action: 'mismatch', targetBaseUrl: args.linkBaseUrl }
  }
  return { action: 'open' }
}
