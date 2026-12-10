import { Model } from 'marg/orm'
import type { PostPolicy } from '../policies/PostPolicy.js'
import { User } from './User.js'

// The policy is named in the extends line. `import type` is enough: Marg reads it from the source.
export class Post extends Model<'posts', PostPolicy> {
  author() {
    return this.belongsTo(User, 'userId')
  }
}
