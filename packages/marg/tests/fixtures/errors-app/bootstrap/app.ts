import { createApp } from 'marg/core'
import { response } from 'marg/http'
import {
  contexts,
  DailyQuotaExceeded,
  Ignored,
  QuotaExceeded,
  reports,
} from '../src/errors/errors.js'
import { FiltersModule } from '../src/errors/FiltersModule.js'

export default createApp({
  imports: [FiltersModule],
  // `X-User: Ada` logs in as Ada.
  auth: {
    user: (request) => {
      const name = request.header('x-user')
      return name === undefined ? null : ({ id: 1, name } as never)
    },
  },
  errors: {
    report: [
      [
        QuotaExceeded,
        (error, context) => {
          contexts.push(context)
          reports.push(`quota: ${error.limit}`)
        },
      ],
      [Error, (error) => reports.push(`any: ${error.message}`)],
    ],
    render: [
      [Ignored, () => undefined],
      [
        QuotaExceeded,
        (error, request) =>
          response({ message: error.message, limit: error.limit, path: request.path }, 409),
      ],
    ],
    dontReport: [DailyQuotaExceeded],
  },
})
