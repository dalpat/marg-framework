import { Model } from 'marg/orm'
import { User } from './User.js'

/** User has no profiles() relation: the nested check goes through this belongsTo. */
export class Profile extends Model<'profiles'> {
  static override timestamps = false

  user() {
    return this.belongsTo(User)
  }
}
