import { Controller, Get, Param } from '@nestjs/common'

/** Nest's own style: Nest's rules, no binding. */
@Controller('api/nest/posts')
export class NestPostController {
  @Get(':post')
  show(@Param('post') post: string) {
    return { post }
  }
}
