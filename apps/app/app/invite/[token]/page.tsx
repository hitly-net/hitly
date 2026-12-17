import { AuthLayout } from '@/components/auth-layout'
import { InviteAccept } from '@/components/invite-accept'
import { safeReturnPath } from '@/lib/safe-return'

export const metadata = { title: 'Accept invite', referrer: 'no-referrer' }

export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>
  searchParams?: Promise<{ next?: string | string[] }>
}) {
  const { token } = await params
  const next = safeReturnPath((await searchParams)?.next)
  return (
    <AuthLayout title="Accept invite">
      <InviteAccept token={token} next={next} />
    </AuthLayout>
  )
}
