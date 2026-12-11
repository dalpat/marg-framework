import { allowEveryone, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'
import { User } from '../../models/User.js'

export class RegisterRequest extends FormRequest {
  authorize() {
    return allowEveryone()
  }

  rules() {
    return {
      name: rule.string().required().max(255),
      email: rule.string().required().email().max(255).unique(User, 'email'),
      password: rule.string().required().min(8).confirmed(), // and passwordConfirmation
      deviceName: rule.string().max(255), // API tools and apps: the token's name (optional)
    }
  }
}
