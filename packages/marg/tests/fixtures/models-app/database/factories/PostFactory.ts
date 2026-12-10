import { factory } from 'marg/orm'
import { Post } from '../../src/models/Post.js'
import { User } from '../../src/models/User.js'

const PostFactory = factory(
  Post,
  (fake) => ({
    userId: User.factory(),
    title: fake.lorem.sentence(),
    body: fake.lorem.paragraph(),
  }),
  {
    published: () => ({ published: true, publishedAt: new Date() }),
  },
)

export default PostFactory

declare module 'marg/orm' {
  interface ModelFactories {
    posts: typeof PostFactory
  }
}
