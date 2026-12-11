import { HttpCode } from '@nestjs/common'
import { Auth, Hash } from 'marg/auth'
import { RateLimiter } from 'marg/cache'
import { TooManyRequestsException } from 'marg/http'
import { ValidationException } from 'marg/validation'
import { User } from '../../models/User.js'
import type { LoginRequest } from '../requests/LoginRequest.js'
import type { RegisterRequest } from '../requests/RegisterRequest.js'
import type { TokenRequest } from '../requests/TokenRequest.js'

// Your frontend logs in with a session cookie (`/api/login`). API tools and mobile apps get a
// token (`/api/token`) and send `Authorization: Bearer <token>`: they need no cookies or CSRF.
export class AuthController {
  /** POST /api/register: makes the user and logs them in (a session for your frontend). */
  async register(request: RegisterRequest) {
    const { name, email, password } = request.validated()
    const user = await User.create({ name, email, password: await Hash.make(password) })
    await Auth.login(user)
    return user
  }

  /** POST /api/login: a session cookie for your frontend. 5 tries a minute per email + IP. */
  @HttpCode(200)
  async login(request: LoginRequest) {
    const { email, password, remember } = request.validated()
    await limitTries(`login:${email.toLowerCase()}|${request.ip()}`, () =>
      Auth.attempt(email, password, { remember: remember ?? false }),
    )
    return Auth.user()
  }

  /** POST /api/token: a token for API tools and mobile apps. The token text is shown only now. */
  async token(request: TokenRequest) {
    const { email, password, deviceName, abilities = ['*'] } = request.validated()
    await limitTries(`login:${email.toLowerCase()}|${request.ip()}`, () =>
      Auth.once(email, password),
    )
    const { plainTextToken, token } = await Auth.userOrFail().createToken(deviceName, abilities)
    return { token: plainTextToken, id: token.id, name: token.name, abilities: token.abilities }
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

/** 5 tries a minute for each key (email + IP): login and token share them. */
async function limitTries(key: string, check: () => Promise<boolean>) {
  if (await RateLimiter.tooManyAttempts(key, 5)) {
    const seconds = await RateLimiter.availableIn(key)
    throw new TooManyRequestsException(
      `Too many login attempts. Please try again in ${seconds} seconds.`,
      seconds,
    )
  }
  if (!(await check())) {
    await RateLimiter.hit(key)
    throw new ValidationException({ email: ['These credentials do not match our records.'] })
  }
  await RateLimiter.clear(key)
}
