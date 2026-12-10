import { factory } from 'marg/orm'
import { User } from '../../src/models/User.js'

const UserFactory = factory(
  User,
  (fake) => ({
    name: fake.person.fullName(),
    email: fake.internet.email(),
    emailVerifiedAt: new Date(),
    password: 'secret',
  }),
  {
    unverified: () => ({ emailVerifiedAt: null }),
  },
)

export default UserFactory

declare module 'marg/orm' {
  interface ModelFactories {
    users: typeof UserFactory
  }
}
