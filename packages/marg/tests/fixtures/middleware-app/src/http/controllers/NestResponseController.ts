import { Header, HttpCode, Redirect, Res, StreamableFile } from '@nestjs/common'
import { response } from 'marg/http'

/** Nest's own ways to answer: @Res(), @Redirect(), StreamableFile, @HttpCode(), @Header(). */
export class NestResponseController {
  raw(@Res() reply: { json(body: unknown): void }) {
    reply.json({ raw: true })
  }

  passthrough(@Res({ passthrough: true }) reply: { setHeader(name: string, value: string): void }) {
    reply.setHeader('X-Own', 'yes')
    return { passthrough: true }
  }

  @Redirect('/api/trace', 302)
  redirect() {}

  rawTraced(@Res() reply: { json(body: unknown): void }) {
    reply.json({ raw: true })
  }

  @Redirect('/api/trace', 302)
  redirectTraced() {}

  file() {
    return new StreamableFile(Buffer.from('hello file'), { type: 'text/plain' })
  }

  @HttpCode(202)
  @Header('X-Own', 'yes')
  accepted() {
    return { accepted: true }
  }

  made() {
    return response({ made: true }, 201).header('X-Made', 'yes')
  }
}
