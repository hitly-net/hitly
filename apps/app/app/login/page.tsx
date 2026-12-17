import Link from 'next/link'
import { SocialAuthButtons } from '@hitly/cloud/auth/buttons'
import { AuthForm } from '@/components/auth-form'
import { AuthLayout } from '@/components/auth-layout'
import { PasskeySignIn } from '@/components/passkey-sign-in'
import { safeReturnPath } from '@/lib/safe-return'
import { isSignupEnabled } from '@/lib/signup'

export const metadata = { title: 'Log in' }

export default async function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ next?: string | string[] }>
}) {
  const showSignup = isSignupEnabled()
  // Single server-side validation point for the proxy-supplied return URL
  // (hitly#353). Unsafe or absent values fall back to each control's default.
  const redirectTo = safeReturnPath((await searchParams)?.next)

  return (
    <AuthLayout title="Log in">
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
