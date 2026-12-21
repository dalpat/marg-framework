import { abort, type Next, type Request, routeModel } from 'marg/http'

/** Reads the bound post (it runs after 'auth', so the post is loaded). */
export class EnsurePostOpen {
  handle(request: Request, next: Next) {
    if (routeModel(request, 'post').title === 'Closed') abort(423, 'This post is closed.')
    return next()
  }
}
