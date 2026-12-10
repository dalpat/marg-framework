import { factory } from 'marg/orm'
import { Post } from '../../src/models/Post.js'
import { User } from '../../src/models/User.js'

export default factory(Post, (fake) => ({
  userId: User.factory(),
  title: fake.lorem.sentence(),
  body: fake.lorem.paragraph(),
}))
