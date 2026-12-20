import type { Next, Request } from 'marg/http'

/** A mistake (TypeScript says so): it calls next() but returns nothing. */
export class ForgetsReturn {
  async handle(_request: Request, next: Next) {
    await next()
  }
}

/** The same mistake without async: next()'s promise is left alone. */
export class ForgetsReturnSync {
  handle(_request: Request, next: Next) {
    next()
  }
}
