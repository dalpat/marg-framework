import { HttpCode } from '@nestjs/common'
import { Auth, Hash } from 'marg/auth'
import { RateLimiter } from 'marg/cache'
import { TooManyRequestsException } from 'marg/http'
import { ValidationException } from 'marg/validation'
import { User } from '../../models/User.js'
import type { LoginRequest } from '../requests/LoginRequest.js'
import type { RegisterRequest } from '../requests/RegisterRequest.js'

// One login for every client:
// - your own frontend gets the user and a session cookie;
// - API tools and apps (Insomnia, Postman, mobile) get `{ user, token }`: send the token as
//   `Authorization: Bearer <token>`. No cookies or CSRF headers needed.
export class AuthController {
  /** POST /api/register: makes the user and logs them in. */
  async register(request: RegisterRequest) {
    const { name, email, password, deviceName } = request.validated()
    const user = await User.create({ name, email, password: await Hash.make(password) })
    await Auth.login(user)
    return loggedIn(user, deviceName ?? clientName(request.header('user-agent')))
  }

  /** POST /api/login: 5 tries a minute per email + IP. */
  @HttpCode(200)
  async login(request: LoginRequest) {
    const { email, password, remember, deviceName } = request.validated()
    const key = `login:${email.toLowerCase()}|${request.ip()}`
    // Counts this try and checks the limit in one step, so tries sent at the same time can't
    // all slip through.
    const allowed = await RateLimiter.attempt(key, 5, async () => {
      if (!(await Auth.attempt(email, password, { remember: remember ?? false }))) {
        throw new ValidationException({ email: ['These credentials do not match our records.'] })
      }
    })
    if (!allowed) {
      const seconds = await RateLimiter.availableIn(key)
      throw new TooManyRequestsException(
        `Too many login attempts. Please try again in ${seconds} seconds.`,
        seconds,
      )
    }
    await RateLimiter.clear(key)
    return loggedIn(Auth.userOrFail(), deviceName ?? clientName(request.header('user-agent')))
  }

  /** POST /api/logout: ends the session, or deletes the token the request used. */
  @HttpCode(204)
  async logout() {
    await Auth.logout()
  }

  /** GET /api/user: the logged-in user. */
  user() {
    return Auth.user()
  }
}

/** Your frontend: the user (it has the session cookie). API tools and apps: the user and a token. */
async function loggedIn(user: User, deviceName: string) {
  if (!Auth.isApiClient()) return user
  const { plainTextToken } = await user.createToken(deviceName)
  return { user, token: plainTextToken } // the token text is shown only now
}

/** A token name from the client, like 'Insomnia' from 'insomnia/12.1.0'. */
function clientName(userAgent: string | undefined) {
  const product = userAgent?.split(/[\s/]/)[0]?.trim()
  return product === undefined || product === '' ? 'API client' : product.slice(0, 255)
}
