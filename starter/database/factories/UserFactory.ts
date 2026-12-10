import { now } from 'marg/core'
import { factory } from 'marg/orm'
import { User } from '../../src/models/User.js'

const UserFactory = factory(
  User,
  (fake) => ({
    name: fake.person.fullName(),
    email: fake.internet.email(),
    emailVerifiedAt: now(),
    // The bcrypt hash of 'password', so factory users can log in.
    password: '$2b$12$P0ns9BdhBYhx2R0NpCvjxOerkNs3KebRq4QJO/nzi.LK0mprk4.AC',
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
