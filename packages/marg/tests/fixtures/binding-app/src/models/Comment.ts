import { Model } from 'marg/orm'
import { Post } from './Post.js'

/** post(): how a route that takes only the comment finds the post of /posts/:post. */
export class Comment extends Model<'comments'> {
  post() {
    return this.belongsTo(Post)
  }
}
