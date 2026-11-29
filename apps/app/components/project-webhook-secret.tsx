'use client'

import { useState } from 'react'
import {
  regenerateProjectWebhookSecret,
  revealProjectWebhookSecret,
  type WebhookSecretRevealResult,
  type WebhookSecretRotateResult,
} from '@/actions/projects'
import { VerifyEmailRequiredNotice } from '@/components/verify-email-required'
import { isGateBlockedResult, type GateBlockedResult } from '@/lib/verified-gate'

/**
 * Webhook signing secret card (issue #226). The secret never ships in the
 * initial page source: it is fetched on demand through the gated, audited
 * reveal action and hidden again on demand. Rotation returns the new secret
 * once (view-once) with the overlap window the old key still verifies in.
 */
export function ProjectWebhookSecret({
  projectId,
  keyId,
  readOnly,
  reveal = revealProjectWebhookSecret,
  regenerate = regenerateProjectWebhookSecret,
}: {
  projectId: string
  /** Stable id of the active signing key; safe to show while masked. */
  keyId: string | null
  readOnly?: boolean
  /** Injectable for tests; default to the real gated server actions. */
  reveal?: (projectId: string) => Promise<GateBlockedResult | WebhookSecretRevealResult>
  regenerate?: (projectId: string) => Promise<GateBlockedResult | WebhookSecretRotateResult>
}) {
  const [value, setValue] = useState<string | null>(null)
  const [activeKeyId, setActiveKeyId] = useState(keyId)
  const [shown, setShown] = useState(false)
  const [missing, setMissing] = useState(false)
  const [copied, setCopied] = useState<'secret' | 'env' | null>(null)
  const [busy, setBusy] = useState(false)
  const [justRotated, setJustRotated] = useState(false)
  const [overlapUntil, setOverlapUntil] = useState<number | null>(null)
  const [gateBlocked, setGateBlocked] = useState(false)

  async function copy(kind: 'secret' | 'env', text: string) {
    await navigator.clipboard.writeText(text)
    setCopied(kind)
    window.setTimeout(() => setCopied(null), 1500)
  }

  async function onReveal() {
    if (value && shown) {
      setShown(false)
      return
    }
    if (value) {
      setShown(true)
      return
    }
    setBusy(true)
    try {
      const next = await reveal(projectId)
      if (isGateBlockedResult(next)) {
        setGateBlocked(true)
        return
      }
      setGateBlocked(false)
      if ('error' in next) {
        setMissing(true)
        return
      }
      setValue(next.webhookSecret)
      setActiveKeyId(next.keyId)
      setShown(true)
    } finally {
      setBusy(false)
    }
  }

  async function onRegenerate() {
    if (
      !window.confirm(
        'Rotate this webhook signing secret? The origin must pick up the new HITLY_WEBHOOK_SIGNING_SECRETS value; ' +
          'callbacks signed with the old secret verify only during the overlap window.',
      )
    ) {
      return
    }
    setBusy(true)
    try {
      const next = await regenerate(projectId)
      if (isGateBlockedResult(next)) {
        setGateBlocked(true)
        return
      }
      setGateBlocked(false)
      setValue(next.webhookSecret)
      setActiveKeyId(next.keyId)
      setOverlapUntil(next.overlapUntil)
      setShown(true)
      setJustRotated(true)
      setMissing(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-3 max-w-xl">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1 font-mono text-xs break-all">
          {shown && value
            ? value
            : missing
              ? 'No signing key'
              : activeKeyId
                ? `${activeKeyId} · whsec_…`
                : 'No signing key'}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onReveal()}
          className="shrink-0 text-xs text-zinc-500 hover:text-zinc-900 disabled:opacity-50 dark:hover:text-zinc-100"
        >
          {shown ? 'Hide' : 'Reveal'}
        </button>
        <button
          type="button"
          disabled={busy || !value}
          onClick={() => void copy('secret', value ?? '')}
          className="shrink-0 text-xs text-zinc-500 hover:text-zinc-900 disabled:opacity-50 dark:hover:text-zinc-100"
        >
          {copied === 'secret' ? 'Copied' : 'Copy'}
        </button>
        <button
          type="button"
          disabled={busy || !value}
          onClick={() => void copy('env', `HITLY_WEBHOOK_SIGNING_SECRETS=${value ?? ''}`)}
          className="shrink-0 text-xs text-zinc-500 hover:text-zinc-900 disabled:opacity-50 dark:hover:text-zinc-100"
        >
          {copied === 'env' ? 'Copied' : 'Copy .env'}
        </button>
        {readOnly ? null : (
        <button
          type="button"
          disabled={busy}
          onClick={() => void onRegenerate()}
          className="shrink-0 text-xs text-zinc-500 hover:text-zinc-900 disabled:opacity-50 dark:hover:text-zinc-100"
        >
          {busy ? 'Working…' : 'Rotate'}
        </button>
        )}
      </div>
      {justRotated ? (
        <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 font-mono text-xs break-all dark:border-amber-900 dark:bg-amber-950">
          Copy now — the previous secret stops verifying{' '}
          {overlapUntil ? `at ${new Date(overlapUntil * 1000).toLocaleString()}` : 'when the overlap window ends'}:{' '}
          {value}
        </p>
      ) : null}
      {gateBlocked ? <VerifyEmailRequiredNotice /> : null}
    </div>
  )
}
