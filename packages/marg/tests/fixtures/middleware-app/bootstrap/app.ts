import { createApp } from 'marg/core'
import { GlobalMaintenance } from '../src/http/middleware/GlobalMaintenance.js'
import { Trace } from '../src/http/middleware/Trace.js'

export default createApp({
  // `X-User: Ada` logs in as Ada; `X-Plan: pro` makes her a subscriber.
  auth: {
    user: (request) => {
      const name = request.header('x-user')
      const plan = request.header('x-plan') ?? 'free'
      const role = request.header('x-user-role') ?? 'member'
      return name === undefined ? null : ({ id: 1, name, plan, role } as never)
    },
  },
  middleware: {
    global: [[Trace, 'global'], GlobalMaintenance],
    api: [[Trace, 'api']],
    web: [[Trace, 'web']],
  },
})
