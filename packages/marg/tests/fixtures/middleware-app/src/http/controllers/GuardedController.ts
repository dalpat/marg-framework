import { type CanActivate, type ExecutionContext, Req, UseGuards } from '@nestjs/common'
import { traceOf } from '../middleware/Trace.js'

/** A Nest guard: no `X-Deny` header, or Nest answers 403. */
export class DenyGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>()
    return request.headers['x-deny'] === undefined
  }
}

/** A Nest guard that reads request.user: it needs the 'auth' check to run before it. */
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<{ user: { role: string } | null }>()
    return (request.user as { role: string }).role === 'admin'
  }
}

export class GuardedController {
  @UseGuards(AdminGuard)
  roleGuarded() {
    return { admin: true }
  }

  @UseGuards(DenyGuard)
  index(@Req() request: object) {
    return { trace: [...traceOf(request)] }
  }
}
