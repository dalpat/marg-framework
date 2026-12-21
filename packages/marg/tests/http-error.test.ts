/**
 * `HttpError` (marg/http): the one way for an app's own error class to set an HTTP status, like
 * Laravel's HttpException. The answers it gives are in errors.test.ts.
 */
import { describe, expect, expectTypeOf, test } from 'vitest'
import { HttpError, type HttpErrorOptions } from '../src/http/index.js'

class OutOfStock extends HttpError {
  override status = 409
}
class ServiceUnavailable extends HttpError {
  override status = 503
  override headers = { 'Retry-After': 60 }
}
class SoldOut extends OutOfStock {}

describe('HttpError', () => {
  test('a subclass sets its status in a field; name is the class name', () => {
    const error = new SoldOut('Sold out.')
    expect(error).toBeInstanceOf(Error)
    expect([error.status, error.message, error.name, String(error)]).toEqual([
      409,
      'Sold out.',
      'SoldOut',
      'SoldOut: Sold out.',
    ])
    expect(new ServiceUnavailable().headers).toEqual({ 'Retry-After': 60 })
  })

  test('or in the constructor: status, headers, cause', () => {
    const cause = new Error('db down')
    const error = new HttpError('Down.', { status: 503, headers: { 'Retry-After': 30 }, cause })
    expect([error.status, error.headers, error.cause, error.name]).toEqual([
      503,
      { 'Retry-After': 30 },
      cause,
      'HttpError',
    ])
    expect(new HttpError().status).toBe(500)
  })

  test('a wrong status in the constructor is an error at once, naming the class', () => {
    expect(() => new OutOfStock('x', { status: 700 })).toThrow(
      'OutOfStock: an HttpError’s status must be a number from 400 to 599, got 700.',
    )
    expect(() => new HttpError('x', { status: 200 })).toThrow('got 200')
    expect(() => new HttpError('x', { status: Number.NaN })).toThrow('got NaN')
  })

  test('typed', () => {
    expectTypeOf<ConstructorParameters<typeof HttpError>[1]>().toEqualTypeOf<
      HttpErrorOptions | undefined
    >()
    // @ts-expect-error: the status is a number
    expect(() => new HttpError('x', { status: '409' })).toThrow()
    expectTypeOf<HttpErrorOptions['headers']>().toEqualTypeOf<
      Readonly<Record<string, string | number>> | undefined
    >()
  })
})
