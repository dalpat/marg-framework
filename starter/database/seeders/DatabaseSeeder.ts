import { seeder } from 'marg/orm'
import { User } from '../../src/models/User.js'

// `marg db:seed` runs this (in one transaction). Call other seeders with `call(OtherSeeder)`.
export default seeder(async () => {
  await User.factory().create({ name: 'Test User', email: 'test@example.com' })
})
