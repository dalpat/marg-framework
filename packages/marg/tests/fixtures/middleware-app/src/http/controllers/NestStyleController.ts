import { Controller, Get, Req, Res, Sse } from '@nestjs/common'
import { of } from 'rxjs'
import { traceOf } from '../middleware/Trace.js'

/** The Nest way: no route file. Global middleware runs here too; the api and web groups don't. */
@Controller('nest')
export class NestStyleController {
  @Get()
  index(@Req() request: object) {
    return { trace: [...traceOf(request)] }
  }

  @Get('raw')
  raw(@Res() reply: { json(body: unknown): void }) {
    reply.json({ raw: true })
  }

  @Sse('events')
  events() {
    return of({ data: 'one' }, { data: 'two' })
  }
}
