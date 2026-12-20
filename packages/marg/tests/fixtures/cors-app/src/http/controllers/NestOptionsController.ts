import { Controller, Options } from '@nestjs/common'

/** The Nest way: an OPTIONS route under /api. Only a real preflight is CORS's to answer. */
@Controller('api/nest')
export class NestOptionsController {
  @Options('x')
  options() {
    return { nest: true }
  }
}
