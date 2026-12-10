import { Module } from '@nestjs/common'
import { SecretService } from './SecretService.js'

/** Provides SecretService, but forgets to export it. */
@Module({
  providers: [SecretService],
})
export class SecretModule {}
