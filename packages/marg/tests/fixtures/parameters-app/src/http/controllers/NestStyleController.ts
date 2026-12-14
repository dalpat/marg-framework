import { Controller, Get, Post } from '@nestjs/common'
import type { StorePostRequest } from '../requests/StorePostRequest.js'

/** Nest's own decorators: Nest's rules. Nest starts with a parameter nothing fills. */
@Controller('nest')
export class NestStyleController {
  @Get()
  index(filter: { title: string }) {
    return { filter: String(filter) }
  }

  @Post()
  store(request: StorePostRequest) {
    return request.validated()
  }
}
