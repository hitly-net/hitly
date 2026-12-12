'use client'

import * as React from 'react'
import { createAuthClient } from 'better-auth/react'
import { SOCIAL_PROVIDER_LABELS, enabledSocialProviders, type SocialProviderName } from './providers'

/**
 * Social sign-in buttons for the sign-up and login pages.
 *
 * Renders one button per provider that is actually configured server-side in
 * Better Auth's `socialProviders` (the shared source in ./providers). With
 * no provider configured — the OSS default — nothing renders: the sign-in
 * surface is email/password and passkey only. Do not add hard-coded
 * provider buttons here; configure the provider in ./providers instead.
 *
 * Clicking a button starts Better Auth's social sign-in (OAuth round trip
 * through /api/auth). `redirectTo` is a server-validated same-site return
 * path (hitly#353): it is passed as the provider `callbackURL` so the user
 * comes back to their deep link, and omitted when absent so Better Auth's
 * own default applies. Unsafe values never reach here — the server validates
 * `next`/`callbackURL` at every entry point, and the catch-all auth route
 * re-checks `callbackURL` server-side as the backstop.
 */
export function SocialAuthButtons({ redirectTo }: { redirectTo?: string }) {
  const providers = enabledSocialProviders()
  const [error, setError] = React.useState<string | null>(null)
  if (providers.length === 0) return null

  async function signInWith(provider: SocialProviderName) {
    setError(null)
    try {
      const authClient = createAuthClient({})
      const result = await authClient.signIn.social({
        provider,
        ...(redirectTo ? { callbackURL: redirectTo } : {}),
      })
      if (result?.error) setError('That sign-in attempt did not complete. Please try again.')
    } catch {
      setError('That sign-in attempt did not complete. Please try again.')
    }
  }

  return React.createElement(
    'div',
    { className: 'space-y-2' },
    providers.map((provider) =>
      React.createElement(
        'button',
        {
          key: provider,
          type: 'button',
          'data-social-provider': provider,
          className:
            'w-full rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800',
          onClick: () => void signInWith(provider),
        },
        SOCIAL_PROVIDER_LABELS[provider],
      ),
    ),
    error
      ? React.createElement('p', { role: 'alert', className: 'text-sm text-red-600' }, error)
      : null,
  )
}
