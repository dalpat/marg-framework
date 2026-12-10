import { authenticated, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

export class CreateTokenRequest extends FormRequest {
  authorize() {
    return authenticated()
  }

  rules() {
    return {
      name: rule.string().required().max(255),
      abilities: rule.array(rule.string().required().max(255)), // like ['posts:read']; default ['*']
    }
  }
}
