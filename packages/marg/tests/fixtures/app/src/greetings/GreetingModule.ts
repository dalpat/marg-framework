import { Module } from '@nestjs/common'
import { GreetingService } from './GreetingService.js'

/** A plain Nest module, added in bootstrap/app.ts (the Nest way). */
@Module({
  providers: [GreetingService],
  exports: [GreetingService],
})
export class GreetingModule {}
