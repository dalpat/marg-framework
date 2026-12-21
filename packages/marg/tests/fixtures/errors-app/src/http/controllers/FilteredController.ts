import { UseFilters } from '@nestjs/common'
import { abort } from 'marg/http'
import { TeapotFilter } from '../../errors/FiltersModule.js'

/** A route-file controller with a class-level Nest filter. */
@UseFilters(TeapotFilter)
export class FilteredController {
  index(): never {
    abort(404, 'Caught by the class filter')
  }
}
