import { Controller, Get } from '@nestjs/common'

/** Nest's own controller, outside /api: like a web route. */
@Controller('nest')
export class NestErrorController {
  @Get('broken')
  broken(): never {
    throw new Error('Nest controller broke')
  }
}
