import Link from 'next/link'
import { redirect } from 'next/navigation'
import { SocialAuthButtons } from '@hitly/cloud/auth/buttons'
import { AuthForm } from '@/components/auth-form'
import { AuthLayout } from '@/components/auth-layout'
import { EarlyAccessForm } from '@/components/early-access-form'
import { SignupAgeGate } from '@/components/signup-age-gate'
import { PRIVACY_URL, TERMS_URL } from '@/lib/legal-links'
import { safeReturnPath } from '@/lib/safe-return'
import { inviteAcceptPathFromSignup, isSignupEnabled } from '@/lib/signup'

export const metadata = { title: 'Sign up' }

export default async function SignupPage({
  searchParams,
}: {
  searchParams?: Promise<{ invite?: string | string[]; next?: string | string[] }>
}) {
  const params = await searchParams
  const invitePath = inviteAcceptPathFromSignup(params?.invite)
  // A return URL handed over from /login survives sign-up, including the
  // 13-or-over confirmation step (#353); unsafe values are dropped here.
  const redirectTo = safeReturnPath(params?.next)
  if (invitePath) redirect(invitePath)
  if (!isSignupEnabled()) {
    return (
      <AuthLayout title="HITLy Cloud">
        <EarlyAccessForm />
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="Create an account">
      <SignupAgeGate>
        <SocialAuthButtons redirectTo={redirectTo} />
        <AuthForm
          action="/api/auth/sign-up/email"
          submitLabel="Sign up"
          extraFields="name"
          extraBody={{ ageConfirmed: true }}
          redirectTo={redirectTo}
        />
      </SignupAgeGate>
      <p className="mt-3 text-xs text-zinc-500">
        By signing up you agree to the{' '}
        <a
          href={TERMS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-zinc-900 dark:hover:text-zinc-50"
        >
          Terms
        </a>{' '}
        and{' '}
        <a
          href={PRIVACY_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-zinc-900 dark:hover:text-zinc-50"
        >
          Privacy Notice
        </a>
        .
      </p>
      <p className="mt-4 text-sm text-zinc-500">
        Already have an account?{' '}
        <Link href={redirectTo ? `/login?next=${encodeURIComponent(redirectTo)}` : '/login'}>Log in</Link>
      </p>
    </AuthLayout>
  )
}
