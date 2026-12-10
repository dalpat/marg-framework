import type { SecretService } from '../../secrets/SecretService.js'

export class SecretController {
  constructor(readonly secrets: SecretService) {}

  show() {
    return {}
  }
}
