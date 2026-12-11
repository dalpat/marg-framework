import { allowEveryone, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

export class LoginRequest extends FormRequest {
  authorize() {
    return allowEveryone()
  }

  rules() {
    return {
      email: rule.string().required().email(),
      password: rule.string().required(),
      remember: rule.boolean(),
      deviceName: rule.string().max(255), // API tools and apps: the token's name (optional)
    }
  }
}
