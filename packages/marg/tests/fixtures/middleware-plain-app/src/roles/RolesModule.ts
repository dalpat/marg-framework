import { type CanActivate, type ExecutionContext, Module, SetMetadata } from '@nestjs/common'
import { APP_GUARD } from '@nestjs/core'

/** `@NeedsRole('admin')` on a controller method. */
export const NeedsRole = (role: string) => SetMetadata('role', role)

/** Reads request.user without checking for a guest: the 'auth' check must run first. */
export class RoleGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const role: unknown = Reflect.getMetadata('role', context.getHandler())
    if (role === undefined) return true
    const request = context.switchToHttp().getRequest<{ user: { role: string } }>()
    return request.user.role === role
  }
}

@Module({ providers: [{ provide: APP_GUARD, useClass: RoleGuard }] })
export class RolesModule {}
