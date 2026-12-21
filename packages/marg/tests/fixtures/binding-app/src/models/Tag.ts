import { Model } from 'marg/orm'

/** Bound by its name: /tags/php. */
export class Tag extends Model<'tags'> {
  static override timestamps = false
  static override routeKey = 'name'
}
