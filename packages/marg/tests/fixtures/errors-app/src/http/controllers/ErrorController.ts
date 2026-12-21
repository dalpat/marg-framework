import {
  BadRequestException,
  ConflictException,
  Param,
  ParseIntPipe,
  Query,
  ServiceUnavailableException,
  UseFilters,
} from '@nestjs/common'
import { deny, denyAsNotFound } from 'marg/auth'
import { abort, HttpError } from 'marg/http'
import {
  AppFilterError,
  AxiosLikeError,
  DailyQuotaExceeded,
  Ignored,
  InvalidOrderLine,
  OpenAiLikeError,
  OutOfStock,
  QuotaExceeded,
  RendersItself,
  RendersNothing,
  ReportsAndGoesOn,
  ReportsItself,
  ServiceUnavailable,
  UpstreamDown,
  WrongStatus,
} from '../../errors/errors.js'
import { TeapotFilter } from '../../errors/FiltersModule.js'
import type { StoreThingRequest } from '../requests/StoreThingRequest.js'

/** Each method fails in its own way. */
export class ErrorController {
  plain(): never {
    throw new Error('Kaboom at /srv/secret')
  }

  thrownString(): never {
    throw 'a string, not an Error'
  }

  quota(): never {
    throw new QuotaExceeded(25)
  }

  dailyQuota(): never {
    throw new DailyQuotaExceeded()
  }

  ignored(): never {
    throw new Ignored('Ignored by its render hook')
  }

  outOfStock(): never {
    throw new OutOfStock()
  }

  serviceUnavailable(): never {
    throw new ServiceUnavailable('Back in two minutes.')
  }

  invalidOrderLine(): never {
    throw new InvalidOrderLine('Line 2 has no product.')
  }

  wrongStatus(): never {
    throw new WrongStatus('Wrong')
  }

  axiosLike(): never {
    throw new AxiosLikeError()
  }

  openAiLike(): never {
    throw new OpenAiLikeError()
  }

  httpErrorInline(): never {
    throw new HttpError('Gone for good.', { status: 410 })
  }

  upstream(): never {
    throw new UpstreamDown()
  }

  rendersItself(): never {
    throw new RendersItself('not shown')
  }

  rendersNothing(): never {
    throw new RendersNothing('Rendered by default')
  }

  reportsItself(): never {
    throw new ReportsItself('I report myself')
  }

  reportsAndGoesOn(): never {
    throw new ReportsAndGoesOn('I report first')
  }

  /** Values that are hard to show: none of them may break reporting or the answer. */
  weird(@Param('kind') kind: string): never {
    const values: Record<string, () => unknown> = {
      'null-prototype': () => Object.create(null),
      symbol: () => Symbol('odd'),
      undefined: () => undefined,
      getters: () =>
        Object.defineProperties(
          {},
          {
            message: {
              get: () => {
                throw new Error('no message')
              },
            },
            status: {
              get: () => {
                throw new Error('no status')
              },
            },
            render: {
              get: () => {
                throw new Error('no render')
              },
            },
            report: {
              get: () => {
                throw new Error('no report')
              },
            },
          },
        ),
      'message-getter': () => {
        const error = new Error('hidden')
        Object.defineProperty(error, 'message', {
          get: () => {
            throw new Error('no message')
          },
        })
        Object.defineProperty(error, 'stack', {
          get: () => {
            throw new Error('no stack')
          },
        })
        return error
      },
    }
    throw (values[kind] ?? (() => new Error('unknown kind')))()
  }

  abort503(): never {
    abort(503, 'Back soon.')
  }

  badRequest(): never {
    throw new BadRequestException('Bad title')
  }

  /** Like Nest's ValidationPipe with class-validator: an array of messages. */
  validationPipe(): never {
    throw new BadRequestException(['title must be a string', 'body should not be empty'])
  }

  /** A body of the app's own, with its own keys. */
  customBody(): never {
    throw new ConflictException({ message: 'The email is taken.', code: 'email_taken' })
  }

  unavailable(): never {
    throw new ServiceUnavailableException('Down for maintenance')
  }

  number(@Param('id', ParseIntPipe) id: number) {
    return { id }
  }

  abort404(): never {
    abort(404)
  }

  abort402(): never {
    abort(402, 'Please subscribe.')
  }

  denied() {
    deny('You do not own this thing.').authorize()
  }

  deniedAsNotFound() {
    denyAsNotFound().authorize()
  }

  echo(@Query('text') text: string): never {
    throw new BadRequestException(`Not allowed: ${text}`)
  }

  store(request: StoreThingRequest) {
    return request.validated()
  }

  members() {
    return { ok: true }
  }

  guests() {
    return { ok: true }
  }

  limited() {
    return { ok: true }
  }

  appFilter(): never {
    throw new AppFilterError('Mine')
  }

  @UseFilters(TeapotFilter)
  methodFilter(): never {
    throw new Error('Caught by the method filter')
  }
}
