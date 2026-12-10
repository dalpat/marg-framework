import { seeder } from 'marg/orm'
import { User } from '../../src/models/User.js'
import PostSeeder from './PostSeeder.js'

export default seeder(async ({ call }) => {
  await User.factory().count(2).create({ password: 'seeded' })
  await call(PostSeeder)
})
