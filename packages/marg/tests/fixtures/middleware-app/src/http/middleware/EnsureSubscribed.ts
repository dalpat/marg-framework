import { Auth } from 'marg/auth'
import { abort, type Next, type Request } from 'marg/http'
import type { BillingService } from '../../services/BillingService.js'

export class EnsureSubscribed {
  constructor(private readonly billing: BillingService) {}

  async handle(_request: Request, next: Next) {
    if (!this.billing.isSubscribed(Auth.user())) abort(402, 'Please subscribe.')
    return next()
  }
}
