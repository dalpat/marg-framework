import { type Next, type Request, response } from 'marg/http'

/** In `global`: answers 503 itself when X-Global-Maintenance is sent, on every route. */
export class GlobalMaintenance {
  handle(request: Request, next: Next) {
    if (request.header('x-global-maintenance') !== undefined) {
      return response({ message: 'Down for maintenance.' }, 503)
    }
    return next()
  }
}
