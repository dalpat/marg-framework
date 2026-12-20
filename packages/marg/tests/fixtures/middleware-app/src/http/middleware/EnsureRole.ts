import { abort, type Next, type Request } from 'marg/http'

export type Role = 'admin' | 'editor'

/** `.middleware([EnsureRole, 'admin'])`: the X-Role header must be the role. */
export class EnsureRole {
  handle(request: Request, next: Next, role: Role) {
    if (request.header('x-role') !== role) abort(403)
    return next()
  }
}
