export class BillingService {
  isSubscribed(user: object | null) {
    return (user as { plan?: string } | null)?.plan === 'pro'
  }
}
