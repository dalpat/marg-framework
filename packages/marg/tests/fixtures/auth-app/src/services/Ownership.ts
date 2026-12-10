import type { Post } from '../models/Post.js'
import type { User } from '../models/User.js'

/** A service a policy gets by constructor injection. */
export class Ownership {
  owns(user: User, post: Post) {
    return post.userId === user.id
  }
}
