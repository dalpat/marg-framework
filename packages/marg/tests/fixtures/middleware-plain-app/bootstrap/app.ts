import { createApp } from 'marg/core'
import { RolesModule } from '../src/roles/RolesModule.js'

// No global middleware, and a Nest APP_GUARD of the app's own that reads request.user.
export default createApp({
  imports: [RolesModule],
  auth: {
    user: (request) => {
      const name = request.header('x-user')
      const role = request.header('x-user-role') ?? 'member'
      return name === undefined ? null : ({ id: 1, name, role } as never)
    },
  },
})
