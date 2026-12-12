import Link from 'next/link'
import { SocialAuthButtons } from '@hitly/cloud/auth/buttons'
import { AuthForm } from '@/components/auth-form'
import { AuthLayout } from '@/components/auth-layout'
import { PasskeySignIn } from '@/components/passkey-sign-in'
import { safeReturnPath } from '@/lib/safe-return'
import { isSignupEnabled } from '@/lib/signup'
import { SUSPENDED_LOGIN_PARAM, SUSPENDED_SIGN_IN_MESSAGE } from '@/lib/suspension-gate'

export const metadata = { title: 'Log in' }

export default async function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const showSignup = isSignupEnabled()
  // Single server-side validation point for the proxy-supplied return URL
  // (hitly#353). Unsafe or absent values fall back to each control's default.
  const params = await searchParams
  const redirectTo = safeReturnPath(params?.next)
  // The auth catch-all redirects a suspended social-callback sign-in here.
  const suspended = params?.[SUSPENDED_LOGIN_PARAM] === '1'

  return (
    <AuthLayout title="Log in">
      {suspended ? (
        <p role="alert" className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {SUSPENDED_SIGN_IN_MESSAGE}
        </p>
      ) : null}
      <SocialAuthButtons redirectTo={redirectTo} />
      <PasskeySignIn redirectTo={redirectTo} />
      <AuthForm action="/api/auth/sign-in/email" submitLabel="Log in" redirectTo={redirectTo} />
      <p className="mt-4 text-sm text-zinc-500">
        <Link href="/forgot-password">Forgot password</Link>
        {showSignup ? (
          <>
            {' · '}
            <Link href={redirectTo ? `/signup?next=${encodeURIComponent(redirectTo)}` : '/signup'}>
              Create an account
            </Link>
          </>
        ) : null}
      </p>
    </AuthLayout>
  )
}
