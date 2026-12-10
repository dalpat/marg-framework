import { createApp } from 'marg/core'
import { User } from '../src/models/User.js'

export default createApp({
  auth: {
    // A fake login for the tests: the user whose id is in the X-User-Id header.
    user: (request) => {
      const id = request.header('x-user-id')
      return id === undefined ? null : User.find(Number(id))
    },
  },
  authorization: {
    // Like Spatie's super-admin: allowed everything, before any policy runs.
    before: async (user) => ((await user.hasRole('super-admin')) ? true : undefined),
  },
})
