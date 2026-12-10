import { HttpCode } from '@nestjs/common'
import { Auth } from 'marg/auth'
import { ValidationException } from 'marg/validation'
import type { LoginRequest } from '../requests/LoginRequest.js'

export class AuthController {
  @HttpCode(200)
  async login(request: LoginRequest) {
    const { email, password, remember } = request.validated()
    if (!(await Auth.attempt(email, password, { remember: remember ?? false }))) {
      throw new ValidationException({ email: ['These credentials do not match our records.'] })
    }
    return Auth.user()
  }

  @HttpCode(204)
  async logout() {
    await Auth.logout()
  }

  user() {
    const user = Auth.userOrFail()
    return { id: user.id, email: user.email, canRead: user.tokenCan('posts:read') }
  }
}
