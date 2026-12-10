import { seeder } from 'marg/orm'
import { Post } from '../../src/models/Post.js'

export default seeder(async () => {
  await Post.factory().count(3).published().create()
})
