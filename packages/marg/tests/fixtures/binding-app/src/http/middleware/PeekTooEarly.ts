import type { Next, Request } from 'marg/http'
import { routeModel } from 'marg/http'

/** Listed before 'auth': the post is not loaded yet. */
export class PeekTooEarly {
  handle(request: Request, next: Next) {
    routeModel(request, 'post')
    return next()
  }
}
