import { factory } from 'marg/orm'
import { User } from '../../src/models/User.js'

const UserFactory = factory(
  User,
  (fake) => ({
    name: fake.person.fullName(),
    email: fake.internet.email(),
    emailVerifiedAt: new Date(),
    password: fake.internet.password(),
  }),
  {
    // User.factory().unverified()
    unverified: () => ({ emailVerifiedAt: null }),
  },
)

export default UserFactory

// Lets `User.factory()` know this factory's states.
declare module 'marg/orm' {
  interface ModelFactories {
    users: typeof UserFactory
  }
}
