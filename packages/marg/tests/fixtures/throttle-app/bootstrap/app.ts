import { createApp } from 'marg/core'
import { Throttle } from 'marg/http'

export default createApp({
  // `X-User: 7` logs in as the user with id 7.
  auth: {
    user: (request) => {
      const id = request.header('x-user')
      return id === undefined ? null : ({ id: Number(id) } as never)
    },
  },
  middleware: {
    api: [Throttle.perMinute(1000)],
    web: [Throttle.perMinute(3)],
  },
})
