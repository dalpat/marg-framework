import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Module,
} from '@nestjs/common'
import { APP_FILTER } from '@nestjs/core'
import { MargExceptionFilter } from 'marg/core'
import { AppFilterError } from './errors.js'

type JsonResponse = { status(code: number): { json(body: unknown): void } }

/** Nest's documented HTTP filter: only HttpExceptions. */
@Catch(HttpException)
export class HttpOnlyFilter implements ExceptionFilter {
  catch(error: HttpException, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse<JsonResponse>()
      .status(error.getStatus())
      .json({ caughtBy: 'http filter', message: error.message })
  }
}

/** A catch-all filter: everything. */
@Catch()
export class CatchAllFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse<JsonResponse>()
      .status(500)
      .json({ caughtBy: 'catch-all', message: (error as Error).message })
  }
}

/** What TrackerFilter saw. */
export const tracked: string[] = []

/** The Nest way to add an error tracker, with Marg's base filter: then Marg's own answer. */
@Catch()
export class TrackerFilter extends MargExceptionFilter {
  override catch(error: unknown, host: ArgumentsHost) {
    tracked.push((error as Error).message)
    return super.catch(error, host)
  }
}

/** The app's own global filter (APP_FILTER), for one error class. */
@Catch(AppFilterError)
export class AppFilter implements ExceptionFilter {
  catch(error: AppFilterError, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse<{ status(code: number): { json(body: unknown): void } }>()
      .status(200)
      .json({ caughtBy: 'global app filter', message: error.message })
  }
}

/** A filter used with @UseFilters() on a class or a method. */
@Catch(HttpException, Error)
export class TeapotFilter implements ExceptionFilter {
  catch(error: Error, host: ArgumentsHost) {
    host
      .switchToHttp()
      .getResponse<{ status(code: number): { json(body: unknown): void } }>()
      .status(418)
      .json({ caughtBy: 'teapot filter', message: error.message })
  }
}

@Module({ providers: [{ provide: APP_FILTER, useClass: AppFilter }] })
export class FiltersModule {}
