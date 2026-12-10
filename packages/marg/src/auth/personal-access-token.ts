/**
 * API tokens, like Laravel Sanctum: `user.createToken('my-phone', ['posts:read'])` gives the plain
 * text token once; the `personal_access_tokens` table keeps only its SHA-256 hash. Clients send it
 * as `Authorization: Bearer <token>`.
 */
import { createHash } from 'node:crypto'
import { currentTime, now } from '../core/clock.js'
import { Model, type ModelConstructor } from '../orm/model.js'
import { tableName } from '../orm/table-info.js'
import type { NewAttributes, TableName } from '../orm/types.js'
import { randomString, sameSecret } from './app-key.js'

/** The tokens table, when `database/types.ts` has it (the starter's migrations make it). */
type TokenTable = Extract<'personal_access_tokens', TableName>

/** What a token can do, beyond being a model. */
export interface TokenAbilities {
  /** True when the token has the ability, or `*` (every ability): `token.can('posts:read')`. */
  can(ability: string): boolean
  /** True when the token does not have the ability. */
  cant(ability: string): boolean
}

/** A row of `personal_access_tokens`. Its `token` field (the hash) is never in JSON. */
export type PersonalAccessToken = Model<TokenTable> & TokenAbilities

/** What `user.createToken()` gives. */
export interface NewAccessToken {
  /** The token to give the client, like `7|Yt3…`. Shown only now: the database keeps a hash. */
  readonly plainTextToken: string
  /** The saved token (name, abilities, expiry). */
  readonly token: PersonalAccessToken
}

/** `user.createToken(name, abilities, { expiresAt })`. */
export interface CreateTokenOptions {
  /** When the token stops working. Default: never. */
  readonly expiresAt?: Date | null
}

const ModelBase = Model as unknown as abstract new (attributes?: object) => object

class PersonalAccessTokenBase extends ModelBase {
  static table = 'personal_access_tokens'
  static hidden: readonly string[] = ['token']

  can(ability: string): boolean {
    const abilities: unknown = (this as { abilities?: unknown }).abilities
    return Array.isArray(abilities) && (abilities.includes('*') || abilities.includes(ability))
  }

  cant(ability: string): boolean {
    return !this.can(ability)
  }
}

/** The `PersonalAccessToken` model class: `PersonalAccessToken.query().where(…)`. */
export interface PersonalAccessTokenConstructor extends Omit<ModelConstructor, 'prototype'> {
  new (attributes?: Partial<NewAttributes<TokenTable>>): PersonalAccessToken
}

/** The model of the `personal_access_tokens` table. */
export const PersonalAccessToken =
  PersonalAccessTokenBase as unknown as PersonalAccessTokenConstructor

/** The token model, for Marg's own code (no app types needed). @internal */
interface TokenRow {
  id: number | string
  tokenableType: string
  tokenableId: number | string
  token: string
  expiresAt: Date | null
  lastUsedAt: Date | null
  save(): Promise<unknown>
}
interface TokenModel {
  create(attributes: object): Promise<TokenRow>
  find(id: number): Promise<TokenRow | null>
}
const tokens = PersonalAccessToken as unknown as TokenModel

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

/** Makes a token for a user. @internal Use `user.createToken()`. */
export async function createAccessToken(
  user: object,
  name: string,
  abilities: readonly string[],
  options: CreateTokenOptions,
): Promise<NewAccessToken> {
  const secret = randomString(40)
  const token = await tokens.create({
    tokenableType: tableName(user.constructor as never),
    tokenableId: (user as { id: unknown }).id,
    name,
    token: sha256(secret),
    abilities: [...abilities],
    expiresAt: options.expiresAt ?? null,
  })
  return {
    plainTextToken: `${token.id}|${secret}`,
    token: token as unknown as PersonalAccessToken,
  }
}

/**
 * The token of a Bearer header value (`7|Yt3…`), when it exists, matches and has not expired.
 * `undefined` when the value does not look like a Marg token (another kind of Bearer token, like
 * a JWT for Passport), so no query runs. @internal
 */
export async function findAccessToken(
  plainText: string,
  userTable: string,
): Promise<TokenRow | null | undefined> {
  const match = /^(\d+)\|(\S+)$/.exec(plainText)
  if (match === null) return undefined
  const [, id, secret] = match as unknown as [string, string, string]
  const token = await tokens.find(Number(id))
  if (token === null || !sameSecret(token.token, sha256(secret))) return null
  if (token.expiresAt !== null && new Date(token.expiresAt).getTime() <= currentTime()) return null
  if (token.tokenableType !== userTable) return null
  return token
}

/** Notes when a token was last used (at most once a minute, to save writes). @internal */
export async function markTokenUsed(token: TokenRow) {
  const last = token.lastUsedAt === null ? 0 : new Date(token.lastUsedAt).getTime()
  if (currentTime() - last < 60_000) return
  token.lastUsedAt = now()
  await token.save()
}

/**
 * Deletes tokens that expired more than `hours` ago (`marg auth:prune-tokens`). Returns how many.
 * @internal
 */
export async function pruneExpiredTokens(hours: number): Promise<number> {
  const before = new Date(currentTime() - hours * 60 * 60 * 1000)
  const query = (
    PersonalAccessToken as unknown as {
      query(): {
        whereNotNull(column: string): {
          where(column: string, operator: string, value: Date): { delete(): Promise<number> }
        }
      }
    }
  ).query()
  return query.whereNotNull('expiresAt').where('expiresAt', '<', before).delete()
}
