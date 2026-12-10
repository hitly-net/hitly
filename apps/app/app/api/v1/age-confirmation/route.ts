import { handleAgeConfirmation } from '@/lib/age-confirmation-route'

export async function POST(request: Request) {
  return handleAgeConfirmation(request)
}
