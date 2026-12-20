import { HttpCode } from '@nestjs/common'

/** A base class with the resource methods: each controller below gets its own routes. */
export abstract class BaseResourceController {
  protected abstract readonly kind: string

  index() {
    return { kind: this.kind }
  }

  @HttpCode(204)
  destroy() {}
}

export class CatController extends BaseResourceController {
  protected readonly kind = 'cats'
}

export class DogController extends BaseResourceController {
  protected readonly kind = 'dogs'
}
