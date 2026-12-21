import { Model } from 'marg/orm'
import type { PostPolicy } from '../policies/PostPolicy.js'
import { Comment } from './Comment.js'

export class Post extends Model<'posts', PostPolicy> {
  comments() {
    return this.hasMany(Comment)
  }
}
