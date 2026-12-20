import { Param, Query } from '@nestjs/common'
import { Cache, RateLimiter } from 'marg/cache'
import { now } from 'marg/core'
import { route, TooManyRequestsException } from 'marg/http'
import { Log } from 'marg/log'

/** Endpoints that show what the test helpers change: cache, time, logs, errors. */
export class ToolController {
  async remember(@Query('value') value: string) {
    await Cache.put('remembered', value, '1 hour')
    return { stored: value }
  }

  async recall() {
    return { value: await Cache.get('remembered') }
  }

  /** The URL of this route, made by route() inside the request. */
  link(@Param('post') post: string) {
    return { url: route('testing.link', { post }) }
  }

  time() {
    return { now: now().toISOString() }
  }

  log() {
    Log.info('Order {id} placed', { id: 42 })
    Log.warning('Stock is low')
    return { logged: true }
  }

  broken(): never {
    throw new Error('The database fell over')
  }

  async limited() {
    if (await RateLimiter.tooManyAttempts('limited', 2)) {
      throw new TooManyRequestsException('Slow down.', await RateLimiter.availableIn('limited'))
    }
    await RateLimiter.hit('limited')
    return { ok: true }
  }
}
