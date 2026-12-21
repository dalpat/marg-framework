import { deny } from 'marg/auth'
import type { Post } from '../models/Post.js'
import type { User } from '../models/User.js'

export class PostPolicy {
  update(user: User, post: Post) {
    return post.userId === user.id || deny('You do not own this post.')
  }

  delete(user: User, post: Post) {
    return post.userId === user.id || deny('You do not own this post.')
  }
}
