import { Model } from 'marg/orm'
import { Comment } from './Comment.js'
import { Post } from './Post.js'
import { Profile } from './Profile.js'

export class User extends Model<'users'> {
  static override hidden = ['password', 'rememberToken']

  posts() {
    return this.hasMany(Post)
  }

  comments() {
    return this.hasMany(Comment)
  }

  profile() {
    return this.hasOne(Profile)
  }
}
