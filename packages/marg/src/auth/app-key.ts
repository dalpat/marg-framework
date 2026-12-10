/**
 * The app key (`APP_KEY` in `.env`, like Laravel's): the secret that signs Marg's cookies. `marg
 * new` makes one, and `marg key:generate` makes a new one.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** A new app key: `base64:` and 32 random bytes, like Laravel's. */
export function generateAppKey(): string {
  return `base64:${randomBytes(32).toString('base64')}`
}

/** The problem with an app key, or `undefined` when it is fine. */
export function appKeyProblem(key: string | undefined): string | undefined {
  if (key === undefined || key === '') {
    return 'APP_KEY is not set. Sessions sign their cookies with it. Run: marg key:generate'
  }
  if (keyBytes(key).length < 32) {
    return 'APP_KEY is too short: it needs 32 bytes. Run: marg key:generate'
  }
  return undefined
}

/** The secret bytes of an app key: `base64:…` is decoded, anything else is used as it is. */
export function keyBytes(key: string): Buffer {
  return key.startsWith('base64:')
    ? Buffer.from(key.slice('base64:'.length), 'base64')
    : Buffer.from(key)
}

/** Signs a value for one purpose (so a signature for one cookie can't be used for another). */
export function sign(key: Buffer, purpose: string, value: string): string {
  return createHmac('sha256', key).update(`${purpose}|${value}`).digest('base64url')
}

/** Compares two secrets in constant time. */
export function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

/** A random string of URL-safe characters (40 characters by default). */
export function randomString(length = 40): string {
  return randomBytes(Math.ceil((length * 3) / 4))
    .toString('base64url')
    .slice(0, length)
}
