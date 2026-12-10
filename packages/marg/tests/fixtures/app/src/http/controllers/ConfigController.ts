import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Config } from 'marg/core'
import { Controller } from 'marg/http'

/** Reads the config the Marg way (the `Config` facade) and the Nest way (`ConfigService`). */
@Injectable()
export class ConfigController extends Controller {
  constructor(private readonly configService: ConfigService) {
    super()
  }

  show() {
    return {
      name: Config.app.name,
      nestName: this.configService.get<string>('app.name'),
      nestStripeKey: this.configService.get<string>('services.stripe.key'),
    }
  }
}
