import type { Next, Request } from 'marg/http'

export class PassThrough {
  handle(_request: Request, next: Next) {
    return next()
  }
}
