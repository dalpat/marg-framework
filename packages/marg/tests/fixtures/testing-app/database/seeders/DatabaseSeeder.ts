import { seeder } from 'marg/orm'
import { User } from '../../src/models/User.js'
import PostSeeder from './PostSeeder.js'

export default seeder(async ({ call }) => {
  await User.factory().create({ name: 'Test User', email: 'test@example.com' })
  await call(PostSeeder)
})
