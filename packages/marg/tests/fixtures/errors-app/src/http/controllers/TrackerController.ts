import { UseFilters } from '@nestjs/common'
import { TrackerFilter } from '../../errors/FiltersModule.js'

/** A filter that extends Marg's base filter: the tracker first, then Marg's own answer. */
@UseFilters(TrackerFilter)
export class TrackerController {
  broken(): never {
    throw new Error('Sent to the tracker')
  }
}
