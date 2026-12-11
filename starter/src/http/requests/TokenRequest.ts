import { allowEveryone, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

/** `POST /api/token`: an API login (Insomnia, a mobile app). Like Sanctum's `device_name`. */
export class TokenRequest extends FormRequest {
  authorize() {
    return allowEveryone()
  }

  rules() {
    return {
      email: rule.string().required().email(),
      password: rule.string().required(),
      deviceName: rule.string().required().max(255), // the token's name, like 'Asha's iPhone'
      abilities: rule.array(rule.string().required().max(255)), // like ['posts:read']; default ['*']
    }
  }
}
