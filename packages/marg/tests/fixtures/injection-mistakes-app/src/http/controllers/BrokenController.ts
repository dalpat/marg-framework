import type { INestApplication } from '@nestjs/common'
import type { Clock } from '../../services/Clock.js'
// @ts-expect-error there is no such file: Marg reports it
import type { Missing } from '../../services/Missing.js'
import type { Settings } from '../../services/Settings.js'

interface Logger {
  log(message: string): void
}

class Helper {}

/** Every parameter here is one Marg cannot inject. */
export class BrokenController {
  constructor(
    readonly logger: Logger,
    readonly settings: Settings,
    // @ts-expect-error no type: Marg reports it
    readonly anything,
    readonly clock: Clock | null,
    readonly helper: Helper,
    readonly missing: Missing,
    readonly app: INestApplication,
  ) {}

  show() {
    return {}
  }
}
