import { Model } from 'marg/orm'

export class Tag extends Model<'tags'> {
  static override timestamps = false
}
