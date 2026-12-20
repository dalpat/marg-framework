import { NotFoundException } from '@nestjs/common'
import type { StorePostRequest } from '../requests/StorePostRequest.js'

/** Counts how often each method ran, so tests can see the controller did not run. */
export const ran: string[] = []

export class ReportController {
  reports() {
    ran.push('reports')
    return { reports: [] }
  }

  admin() {
    ran.push('admin')
    return { admin: true }
  }

  maintenance() {
    ran.push('maintenance')
    return { up: true }
  }

  store(request: StorePostRequest) {
    ran.push('store')
    return request.validated()
  }

  storeForUsers(request: StorePostRequest) {
    ran.push('storeForUsers')
    return request.validated()
  }

  beforeAuth() {
    ran.push('beforeAuth')
    return {}
  }

  afterAuth() {
    ran.push('afterAuth')
    return {}
  }

  guestOnly() {
    return { guest: true }
  }

  /** Slow, then a 404: nothing must be left running when the answer goes out. */
  async missing() {
    await new Promise((resolve) => setTimeout(resolve, 50))
    ran.push('missing')
    throw new NotFoundException('No such report.')
  }

  forgets() {
    ran.push('forgets')
    return {}
  }
}
