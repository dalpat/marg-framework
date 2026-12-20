import { abort, type Next, type Request } from 'marg/http'

/** Lets a request through only with `X-Key: yes`. */
export class RequireKey {
  handle(request: Request, next: Next) {
    if (request.header('x-key') !== 'yes') abort(403, 'No key.')
    return next()
  }
}
