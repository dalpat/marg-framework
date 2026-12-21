import {
  type CanActivate,
  InternalServerErrorException,
  ServiceUnavailableException,
  UseFilters,
  UseGuards,
} from '@nestjs/common'
import { abort } from 'marg/http'
import { CatchAllFilter, HttpOnlyFilter } from '../../errors/FiltersModule.js'

class BrokenGuard implements CanActivate {
  canActivate(): boolean {
    throw new Error('The guard broke')
  }
}

/** Errors answered by the app's own filters: a catch-all on the class, an HTTP filter on some. */
@UseFilters(CatchAllFilter)
export class CaughtController {
  @UseFilters(HttpOnlyFilter)
  unavailable(): never {
    throw new ServiceUnavailableException('Down for maintenance')
  }

  @UseFilters(HttpOnlyFilter)
  internal(): never {
    throw new InternalServerErrorException('Broken inside')
  }

  @UseFilters(HttpOnlyFilter)
  notFound(): never {
    abort(404)
  }

  plain(): never {
    throw new Error('Caught by the catch-all')
  }

  @UseGuards(BrokenGuard)
  guarded() {
    return { ok: true }
  }
}
