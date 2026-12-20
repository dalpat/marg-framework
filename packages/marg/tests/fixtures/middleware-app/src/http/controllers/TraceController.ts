import { Req } from '@nestjs/common'
import { traceOf } from '../middleware/Trace.js'

export class TraceController {
  index(@Req() request: object) {
    return { trace: [...traceOf(request)] }
  }

  grouped(@Req() request: object) {
    return { trace: [...traceOf(request)] }
  }

  page(@Req() request: object) {
    return { trace: [...traceOf(request)] }
  }
}
