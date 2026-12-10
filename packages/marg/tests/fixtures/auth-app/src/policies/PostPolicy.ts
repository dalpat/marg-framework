import { deny, denyAsNotFound } from 'marg/auth'
import type { Post } from '../models/Post.js'
import type { User } from '../models/User.js'
import type { Ownership } from '../services/Ownership.js'

export class PostPolicy {
  constructor(readonly ownership: Ownership) {}

  /** Editors may update any post. */
  async before(user: User, ability: string) {
    if (ability === 'update' && (await user.hasRole('editor'))) return true
    return undefined
  }

  /** Guests too: the user may be missing. */
  viewAny(_user: User | null) {
    return true
  }

  view(user: User | null, post: Post) {
    return post.published || post.userId === user?.id
  }

  create(user: User) {
    return user.emailVerifiedAt !== null || deny('Please verify your email address first.')
  }

  async update(user: User, post: Post) {
    await Promise.resolve()
    return this.ownership.owns(user, post) || deny('You do not own this post.')
  }

  delete(user: User, post: Post) {
    return this.ownership.owns(user, post) || denyAsNotFound()
  }
}
