'use client'

import { useState } from 'react'
import {
  addProjectCallback,
  removeProjectCallback,
  rotateProjectCallbackSecret,
  setProjectCallbackReceiveDecisionsWithoutCallbackUrl,
} from '@/actions/projects'
import { VerifyEmailRequiredNotice } from '@/components/verify-email-required'
import { isGateBlockedResult, type GateBlockedResult } from '@/lib/verified-gate'
import type { RegisteredCallbackPublic } from '@/lib/registered-callbacks'

/**
 * Project settings → Callbacks (issue #222).
 *
 * The secret is write-only by construction: the field is type="password" with
 * autoComplete="off", it is never repopulated from the server, and the row
 * renders only the non-reversing fingerprint. Rotating clears the input and
 * shows the new fingerprint — there is deliberately no reveal or copy button,
 * because nothing past the moment of entry can read the secret back.
 */

interface CallbackModeOption {
  value: 'bearer' | 'standard-webhooks' | 'hub-signature-256'
  label: string
  hint: string
}

// Mirrors CALLBACK_AUTH_MODES (@hitly/plugin-http/callback-auth). Inlined
// rather than imported so the node:crypto-backed signing module never enters
// the client bundle; the labels carry the header contract the receiver needs.
const CALLBACK_MODES: CallbackModeOption[] = [
  {
    value: 'bearer',
    label: 'Bearer token',
    hint: 'Sends Authorization: Bearer <secret>',
  },
  {
    value: 'standard-webhooks',
    label: 'Standard Webhooks',
    hint: 'Sends webhook-id, webhook-timestamp and webhook-signature: v1,<base64 HMAC>',
  },
  {
    value: 'hub-signature-256',
    label: 'GitHub X-Hub-Signature-256',
    hint: 'Sends X-Hub-Signature-256: sha256=<hex HMAC of the body>',
  },
]

type ActionResult =
  | { ok: true; callback: RegisteredCallbackPublic }
  | { error: string }
  | GateBlockedResult

export interface ProjectCallbacksProps {
  projectId: string
  callbacks: RegisteredCallbackPublic[]
  readOnly?: boolean
  /** Injectable for tests; default to the real gated server actions. */
  add?: (
    projectId: string,
    input: { url: string; authMode: string; secret: string; receiveDecisionsWithoutCallbackUrl?: boolean },
  ) => Promise<ActionResult>
  rotate?: (projectId: string, id: string, secret: string) => Promise<ActionResult>
  remove?: (projectId: string, id: string) => Promise<{ ok: true } | { error: string } | GateBlockedResult>
  setReceive?: (
    projectId: string,
    id: string,
    receiveDecisionsWithoutCallbackUrl: boolean,
  ) => Promise<ActionResult>
}

export function ProjectCallbacks({
  projectId,
  callbacks,
  readOnly,
  add = addProjectCallback,
  rotate = rotateProjectCallbackSecret,
  remove = removeProjectCallback,
  setReceive = setProjectCallbackReceiveDecisionsWithoutCallbackUrl,
}: ProjectCallbacksProps) {
  const [url, setUrl] = useState('')
  const [authMode, setAuthMode] = useState<CallbackModeOption['value']>('bearer')
  const [secret, setSecret] = useState('')
  // Issue #158: off by default, like the stored default.
  const [receiveDecisions, setReceiveDecisions] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [gateBlocked, setGateBlocked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [rotatingId, setRotatingId] = useState<string | null>(null)
  const [rotateSecret, setRotateSecret] = useState('')

  const modeHint = CALLBACK_MODES.find((mode) => mode.value === authMode)?.hint ?? ''

  async function onAdd(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const result = await add(projectId, {
        url,
        authMode,
        secret,
        receiveDecisionsWithoutCallbackUrl: receiveDecisions,
      })
      if (isGateBlockedResult(result)) {
        setGateBlocked(true)
        return
      }
      setGateBlocked(false)
      if ('error' in result) {
        setError(result.error)
        return
      }
      // Write-only: wipe the field so the entered secret never lingers, and
      // let the server-rendered list (revalidated) show the new fingerprint.
      setUrl('')
      setSecret('')
      setReceiveDecisions(false)
    } finally {
      setBusy(false)
    }
  }

  async function onToggleReceive(id: string, next: boolean) {
    setBusy(true)
    setError(null)
    try {
      const result = await setReceive(projectId, id, next)
      if (isGateBlockedResult(result)) {
        setGateBlocked(true)
        return
      }
      setGateBlocked(false)
      if ('error' in result) setError(result.error)
    } finally {
      setBusy(false)
    }
  }

  async function onRotate(id: string) {
    setBusy(true)
    setError(null)
    try {
      const result = await rotate(projectId, id, rotateSecret)
      if (isGateBlockedResult(result)) {
        setGateBlocked(true)
        return
      }
      setGateBlocked(false)
      if ('error' in result) {
        setError(result.error)
        return
      }
      setRotatingId(null)
      setRotateSecret('')
    } finally {
      setBusy(false)
    }
  }

  async function onRemove(id: string) {
    if (!window.confirm('Remove this callback? Deliveries to its URL fall back to unauthenticated.')) return
    setBusy(true)
    setError(null)
    try {
      const result = await remove(projectId, id)
      if (isGateBlockedResult(result)) {
        setGateBlocked(true)
        return
      }
      setGateBlocked(false)
      if ('error' in result) setError(result.error)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-3 space-y-6">
      <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
        A registered callback is a URL you own, entered here with its shared secret. When an origin asks with
        <code className="mx-1 rounded bg-zinc-100 px-1 font-mono text-xs dark:bg-zinc-800">callback_url</code>
        that exactly matches a registered URL, HITLy delivers using this secret — the origin does not need to pass
        one. The secret cannot be read back after saving; the fingerprint below is a
        non-reversing check value only. HITLy always verifies the receiver with
        <code className="mx-1 rounded bg-zinc-100 px-1 font-mono text-xs dark:bg-zinc-800">get_decision</code>
        regardless, so a callback is a hint, not a source of truth. Opting a callback in below also receives
        decisions for asks created without
        <code className="mx-1 rounded bg-zinc-100 px-1 font-mono text-xs dark:bg-zinc-800">callback_url</code>
        — an explicit choice per callback, off by default, never a guessed fallback.
      </p>

      {callbacks.length === 0 ? (
        <p className="text-sm text-zinc-500">No callbacks registered.</p>
      ) : (
        <table className="w-full max-w-4xl text-left text-sm">
          <thead className="text-xs uppercase text-zinc-500">
            <tr>
              <th className="py-2 pr-4 font-medium">URL</th>
              <th className="py-2 pr-4 font-medium">Auth</th>
              <th className="py-2 pr-4 font-medium">Secret</th>
              <th className="py-2 pr-4 font-medium" title="Receive decisions for requests created without a callback_url">
                No&nbsp;callback_url
              </th>
              <th className="py-2 font-medium">Added</th>
              {!readOnly ? <th className="py-2 text-right font-medium">Actions</th> : null}
            </tr>
          </thead>
          <tbody>
            {callbacks.map((callback) => {
              const mode = CALLBACK_MODES.find((entry) => entry.value === callback.authMode)
              return (
                <tr key={callback.id} className="border-t border-zinc-200 dark:border-zinc-800">
                  <td className="max-w-xl py-2 pr-4 font-mono text-xs break-all">{callback.url}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">{mode?.label ?? callback.authMode}</td>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    <span className="font-mono text-xs">Secret saved ({callback.fingerprint}…)</span>
                  </td>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    {/* Issue #158 opt-in. Read-only viewers see the state, cannot change it. */}
                    <input
                      type="checkbox"
                      aria-label={`Receive decisions with no callback_url for ${callback.url}`}
                      checked={callback.receiveDecisionsWithoutCallbackUrl === true}
                      disabled={busy || readOnly}
                      onChange={(event) => void onToggleReceive(callback.id, event.target.checked)}
                      className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
                    />
                  </td>
                  <td className="py-2 whitespace-nowrap text-zinc-500">
                    {new Date(callback.createdAt * 1000).toLocaleDateString()}
                  </td>
                  {!readOnly ? (
                    <td className="py-2 text-right whitespace-nowrap">
                      {rotatingId === callback.id ? (
                        <span className="inline-flex items-center gap-2">
                          <input
                            type="password"
                            autoComplete="off"
                            aria-label="New secret"
                            value={rotateSecret}
                            onChange={(event) => setRotateSecret(event.target.value)}
                            className="w-48 rounded border border-zinc-300 bg-white px-2 py-1 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onRotate(callback.id)}
                            className="text-xs text-zinc-900 underline disabled:opacity-50 dark:text-zinc-100"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setRotatingId(null)
                              setRotateSecret('')
                            }}
                            className="text-xs text-zinc-500 hover:text-zinc-900 disabled:opacity-50 dark:hover:text-zinc-100"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setRotatingId(callback.id)
                              setRotateSecret('')
                            }}
                            className="text-xs text-zinc-500 hover:text-zinc-900 disabled:opacity-50 dark:hover:text-zinc-100"
                          >
                            Rotate secret
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onRemove(callback.id)}
                            className="text-xs text-zinc-500 hover:text-red-700 disabled:opacity-50 dark:hover:text-red-400"
                          >
                            Remove
                          </button>
                        </span>
                      )}
                    </td>
                  ) : null}
                </tr>
              )
            })}
          </tbody>
        </table>
      )}

      {readOnly ? (
        <p className="text-xs text-zinc-500">Project admins manage callbacks.</p>
      ) : (
        <form onSubmit={(event) => void onAdd(event)} className="max-w-2xl space-y-3">
          <div>
            <label className="block text-sm font-medium" htmlFor="callback-url">
              Callback URL
            </label>
            <input
              id="callback-url"
              type="url"
              required
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://hooks.example.com/hitly"
              className="mt-1 w-full rounded border border-zinc-300 bg-white px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-900"
            />
          </div>
          <div>
            <label className="block text-sm font-medium" htmlFor="callback-mode">
              Auth mode
            </label>
            <select
              id="callback-mode"
              value={authMode}
              onChange={(event) => setAuthMode(event.target.value as CallbackModeOption['value'])}
              className="mt-1 w-full rounded border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            >
              {CALLBACK_MODES.map((mode) => (
                <option key={mode.value} value={mode.value}>
                  {mode.label}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-zinc-500">{modeHint}</p>
          </div>
          <div>
            <label className="block text-sm font-medium" htmlFor="callback-secret">
              Shared secret
            </label>
            <input
              id="callback-secret"
              type="password"
              required
              autoComplete="off"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              className="mt-1 w-full rounded border border-zinc-300 bg-white px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-900"
            />
            <p className="mt-1 text-xs text-zinc-500">
              At least 16 characters. For Standard Webhooks, paste the whsec_… value your receiver shows. Stored
              with the project credentials (encrypted at rest on HITLy Cloud) and never displayed again.
            </p>
          </div>
          <div>
            <label className="block text-sm font-medium" htmlFor="callback-receive">
              <input
                id="callback-receive"
                type="checkbox"
                checked={receiveDecisions}
                onChange={(event) => setReceiveDecisions(event.target.checked)}
                className="mr-2 h-4 w-4 rounded border-zinc-300 dark:border-zinc-700"
              />
              Receive decisions with no callback_url
            </label>
            <p className="mt-1 text-xs text-zinc-500">
              Off by default. When on, this callback also receives decisions for asks created without a
              <code className="mx-1 rounded bg-zinc-100 px-1 font-mono text-xs dark:bg-zinc-800">callback_url</code>,
              delivered with this entry&apos;s own secret. Requests that do specify a
              <code className="mx-1 rounded bg-zinc-100 px-1 font-mono text-xs dark:bg-zinc-800">callback_url</code>
              are unaffected and never fan out to other registered callbacks.
            </p>
          </div>
          {error ? <p className="text-sm text-red-700 dark:text-red-400">{error}</p> : null}
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
          >
            {busy ? 'Saving…' : 'Add callback'}
          </button>
        </form>
      )}
      {gateBlocked ? <VerifyEmailRequiredNotice /> : null}
    </div>
  )
}
