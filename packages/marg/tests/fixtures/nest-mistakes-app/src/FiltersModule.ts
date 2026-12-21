import { Catch, type ExceptionFilter, Module } from '@nestjs/common'
import { APP_FILTER } from '@nestjs/core'

/** A plain Nest provider whose constructor type was imported with `import type`. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(readonly adapter: unknown) {}

  catch() {}
}
// What TypeScript leaves for `constructor(adapter: HttpAdapterHost)` after `import type`.
Reflect.defineMetadata('design:paramtypes', [Function], AllExceptionsFilter)

@Module({ providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }] })
export class FiltersModule {}
