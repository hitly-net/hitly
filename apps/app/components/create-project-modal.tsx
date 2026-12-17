'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { isListedPluginId } from '@hitly/core'
import { createProject } from '@/actions/projects'
import { VerifyEmailRequiredNotice } from '@/components/verify-email-required'
import { TierLimitNotice } from '@/components/tier-limit-notice'
import { PluginSelect } from '@/components/plugin-select'
import { isGateBlockedResult } from '@/lib/verified-gate'
import { isTierLimitBlockedResult, type TierLimitBlockedResult, type UpgradeHint } from '@/lib/tier-limit-result'

export function CreateProjectModal({
  create = createProject,
  upgrade = null,
  defaultPlugin = 'mastra',
  openOnMount = false,
}: {
  create?: (formData: FormData) => Promise<Awaited<ReturnType<typeof createProject>>>
  upgrade?: UpgradeHint | null
  /** Preselect a listed plugin (e.g. `http` from `/projects?plugin=http`). */
  defaultPlugin?: string
  /** Open the dialog once on mount (used when arriving from MCP consent). */
  openOnMount?: boolean
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const initialPlugin = isListedPluginId(defaultPlugin) ? defaultPlugin : 'mastra'

  useEffect(() => {
    if (openOnMount) dialogRef.current?.showModal()
  }, [openOnMount])
  // A gate-blocked create returns the typed state instead of throwing, so
  // the modal renders "Verify your email to continue" rather than a 500.
  // A tier-cap refusal (live project limit) renders its own refusal notice
  // with the upgrade path.
  const [gateBlocked, setGateBlocked] = useState(false)
  const [tierBlocked, setTierBlocked] = useState<TierLimitBlockedResult | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    try {
      const result = await create(new FormData(event.currentTarget))
      if (isGateBlockedResult(result)) {
        setGateBlocked(true)
        setTierBlocked(null)
      } else if (isTierLimitBlockedResult(result)) {
        setGateBlocked(false)
        setTierBlocked(result)
      } else {
        // Success paths redirect server-side; clear any stale blocked state.
        setGateBlocked(false)
        setTierBlocked(null)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => dialogRef.current?.showModal()}
        className="h-10 shrink-0 rounded-md bg-zinc-900 px-4 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
      >
        New project
      </button>
      <dialog
        ref={dialogRef}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-zinc-200 bg-white p-6 shadow-lg backdrop:bg-zinc-950/40 dark:border-zinc-800 dark:bg-zinc-950"
      >
        <h2 className="text-lg font-semibold">Create project</h2>
        <p className="mt-1 text-sm text-zinc-500">A project maps to one origin and collects its work items.</p>
        <form ref={formRef} onSubmit={onSubmit} className="mt-4 flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-sm text-zinc-500">Name</span>
            <input
              name="name"
              required
              autoFocus
              placeholder="Refunds"
              className="h-10 rounded-md border border-zinc-200 px-3 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm text-zinc-500">Description</span>
            <textarea
              name="description"
              placeholder="Optional"
              className="min-h-20 rounded-md border border-zinc-200 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            />
          </label>
          <PluginSelect defaultValue={initialPlugin} />
          {gateBlocked ? <VerifyEmailRequiredNotice /> : null}
          {tierBlocked ? <TierLimitNotice result={tierBlocked} upgrade={upgrade} /> : null}
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="h-10 rounded-md border border-zinc-200 px-4 text-sm dark:border-zinc-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="h-10 rounded-md bg-zinc-900 px-4 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
            >
              Create
            </button>
          </div>
        </form>
      </dialog>
    </>
  )
}
