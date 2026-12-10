import { Model } from 'marg/orm'
import { User } from './User.js'

export class Profile extends Model<'profiles'> {
  user() {
    return this.belongsTo(User)
  }
}
