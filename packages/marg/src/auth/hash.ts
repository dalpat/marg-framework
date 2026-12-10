import { hash, parseOptions, verify } from '@node-rs/bcrypt'
import { type LoadedConfig, loadedConfigToken } from '../core/config.js'
import { currentFacadeRoot } from '../core/facade.js'

/** The bcrypt cost for new hashes: `hashing.rounds` (`BCRYPT_ROUNDS`, default 12). */
function rounds(): number {
  const config = currentFacadeRoot()?.boundValue(loadedConfigToken) as LoadedConfig | undefined
  return config?.hashing.rounds ?? 12
}

/**
 * Password hashing with bcrypt, like Laravel's `Hash` facade. The work runs outside the event
 * loop (Node's thread pool), so a login never blocks other requests.
 *
 * ```ts
 * const user = await User.create({ ...data, password: await Hash.make(data.password) })
 * if (await Hash.check(password, user.password)) { … }
 * ```
 */
export const Hash = {
  /** Hashes a password with bcrypt (cost: `BCRYPT_ROUNDS` in `.env`, default 12). */
  make(value: string): Promise<string> {
    return hash(value, { cost: rounds() })
  },

  /** True when `value` is the password of `hashedValue`. A missing or broken hash gives false. */
  async check(value: string, hashedValue: string | null | undefined): Promise<boolean> {
    if (hashedValue === null || hashedValue === undefined || hashedValue === '') return false
    return verify(value, hashedValue)
  },

  /** True when the hash was made with another cost (or is not bcrypt): hash the password again. */
  needsRehash(hashedValue: string): boolean {
    try {
      return parseOptions(hashedValue).cost !== rounds()
    } catch {
      return true
    }
  },
} as const
