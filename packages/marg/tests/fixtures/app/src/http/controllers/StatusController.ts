import { Controller, Get } from '@nestjs/common'

/** The Nest way: no route file entry. Marg finds it by scanning src/http/controllers. */
@Controller('status')
export class StatusController {
  @Get()
  show() {
    return { status: 'ok' }
  }
}
