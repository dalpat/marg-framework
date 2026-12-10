import { seeder } from 'marg/orm'
import { User } from '../../src/models/User.js'

// Writes a user, then fails: db:seed runs in one transaction, so the user is not kept.
export default seeder(async () => {
  await User.factory().create({ email: 'kept-only-if-no-transaction@example.com' })
  throw new Error('This seeder fails on purpose.')
})
