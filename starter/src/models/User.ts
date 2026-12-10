import { Model } from 'marg/orm'

export class User extends Model<'users'> {
  /** Left out of JSON, so a returned user never shows these. */
  static override hidden = ['password', 'rememberToken']
}
