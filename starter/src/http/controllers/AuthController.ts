import { HttpCode } from '@nestjs/common'
import { Auth, Hash } from 'marg/auth'
import { RateLimiter } from 'marg/cache'
import { TooManyRequestsException } from 'marg/http'
import { ValidationException } from 'marg/validation'
import { User } from '../../models/User.js'
import type { LoginRequest } from '../requests/LoginRequest.js'
import type { RegisterRequest } from '../requests/RegisterRequest.js'

export class AuthController {
  /** POST /api/register: makes the user and logs them in. */
  async register(request: RegisterRequest) {
    const { name, email, password } = request.validated()
    const user = await User.create({ name, email, password: await Hash.make(password) })
    await Auth.login(user)
    return user
  }

  /** POST /api/login: 5 tries a minute for each email + IP address. */
  @HttpCode(200)
  async login(request: LoginRequest) {
    const { email, password, remember } = request.validated()
    const key = `login:${email.toLowerCase()}|${request.ip()}`

    if (await RateLimiter.tooManyAttempts(key, 5)) {
      const seconds = await RateLimiter.availableIn(key)
      throw new TooManyRequestsException(
        `Too many login attempts. Please try again in ${seconds} seconds.`,
        seconds,
      )
    }

    if (!(await Auth.attempt(email, password, { remember: remember ?? false }))) {
      await RateLimiter.hit(key)
      throw new ValidationException({ email: ['These credentials do not match our records.'] })
    }

    await RateLimiter.clear(key)
    return Auth.user()
  }

  /** POST /api/logout: ends the session (or deletes the API token the request used). */
  @HttpCode(204)
  async logout() {
    await Auth.logout()
  }

  /** GET /api/user: the logged-in user. */
  user() {
    return Auth.user()
  }
}
