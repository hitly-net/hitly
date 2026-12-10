'use client'

import { useState, type ReactNode } from 'react'

/**
 * Required "I confirm I am 13 or over." self-certification for sign-up
 * (hitly-net/hitly#335, Legal review 8 Dec 2026). Unticked by default.
 *
 * Disabling the controls here is UX only — account creation is enforced
 * server-side (lib/age-confirmation.ts). The checkbox also mirrors into a
 * short-lived signed cookie via POST /api/v1/age-confirmation so the
 * affirmation survives the social sign-up OAuth redirect (the callback is a
 * GET with no body); unchecking clears it.
 */
export function SignupAgeGate({ children }: { children: ReactNode }) {
  const [confirmed, setConfirmed] = useState(false)

  function onConfirmChange(next: boolean) {
    setConfirmed(next)
    // Best-effort: if the cookie sync fails the server still rejects
    // unconfirmed social sign-ups, and the email form carries the flag in
    // its body. No user-visible error for this call.
    void fetch('/api/v1/age-confirmation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmed: next }),
      credentials: 'include',
    }).catch(() => undefined)
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-start gap-2 text-sm text-zinc-700 dark:text-zinc-300">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => onConfirmChange(event.target.checked)}
          className="mt-0.5 h-4 w-4 accent-zinc-900 dark:accent-zinc-100"
        />
        <span>I confirm I am 13 or over.</span>
      </label>
      <fieldset
        disabled={!confirmed}
        aria-describedby="age-gate-notice"
        className="flex flex-col gap-3 disabled:opacity-50"
      >
        {children}
      </fieldset>
      {!confirmed ? (
        <p id="age-gate-notice" className="text-xs text-zinc-500">
          Tick the box above to continue. You must be 13 or over — or the age
          the law where you live requires — to create an account.
        </p>
      ) : null}
    </div>
  )
}
