import { AuthLayout } from '@/components/auth-layout'
import { MfaVerifyForm } from '@/components/mfa-verify-form'
import { safeReturnPath } from '@/lib/safe-return'

export const metadata = { title: 'Two-step verification' }

export default async function MfaVerifyPage({
  searchParams,
}: {
  searchParams?: Promise<{ next?: string | string[] }>
}) {
  // The return URL rides through the MFA step via this param (hitly#353);
  // re-validate it here rather than trusting what the browser sends back.
  const redirectTo = safeReturnPath((await searchParams)?.next)

  return (
    <AuthLayout title="Two-step verification">
      <MfaVerifyForm redirectTo={redirectTo} />
    </AuthLayout>
  )
}
