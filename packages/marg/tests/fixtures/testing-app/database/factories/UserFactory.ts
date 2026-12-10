import { now } from 'marg/core'
import { factory } from 'marg/orm'
import { User } from '../../src/models/User.js'

// No `declare module` here: the Marg tests type-check every fixture app together.
export default factory(User, (fake) => ({
  name: fake.person.fullName(),
  email: fake.internet.email(),
  emailVerifiedAt: now(),
  // The bcrypt hash of 'password' (cost 4).
  password: '$2b$04$x0Wh86nSCWsVsk55ZVPLrexuspffljtSrI3/bbM/wepO1lvwIkRpe',
}))
