import { Model } from 'marg/orm'
import { Post } from './Post.js'
import { User } from './User.js'

export class Comment extends Model<'comments'> {
  post() {
    return this.belongsTo(Post)
  }

  user() {
    return this.belongsTo(User)
  }
}
