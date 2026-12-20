import { type Next, type Request, response } from 'marg/http'

/** Answers 503 itself (the controller does not run) when X-Maintenance is sent. */
export class Maintenance {
  handle(request: Request, next: Next) {
    if (request.header('x-maintenance') !== undefined) {
      return response({ message: 'Down for maintenance.' }, 503).header('Retry-After', 60)
    }
    return next()
  }
}
