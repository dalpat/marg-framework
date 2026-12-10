import { Authenticatable } from 'marg/auth'
import { Post } from './Post.js'

export class User extends Authenticatable<'users'> {
  static override hidden = ['password', 'rememberToken']

  posts() {
    return this.hasMany(Post)
  }
}
