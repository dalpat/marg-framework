import { Model } from 'marg/orm'
import { Post } from './Post.js'

export class Tag extends Model<'tags'> {
  static override timestamps = false

  posts() {
    return this.belongsToMany(Post)
  }
}
