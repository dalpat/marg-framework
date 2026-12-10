import { factory } from 'marg/orm'
import { Comment } from '../../src/models/Comment.js'
import { Post } from '../../src/models/Post.js'
import { User } from '../../src/models/User.js'

export default factory(Comment, (fake) => ({
  postId: Post.factory(),
  userId: User.factory(),
  body: fake.lorem.sentence(),
}))
