import { Model, type ModelConstructor } from '../orm/model.js'
import type { Scopes } from '../orm/query.js'
import type { HasMany } from '../orm/relations.js'
import { tableName } from '../orm/table-info.js'
import type { KnownTable, NewAttributes, TableName } from '../orm/types.js'
import { check } from './checks.js'
import {
  type CreateTokenOptions,
  createAccessToken,
  type NewAccessToken,
  PersonalAccessToken,
} from './personal-access-token.js'
import type { AuthorizationResponse } from './responses.js'
import type { AbilityFor, PolicyChecks, PolicyTarget } from './types.js'

/** The policy checks a user model has, plus `authorize()`, which throws when denied. */
export interface UserChecks extends PolicyChecks {
  /**
   * Checks the policy and throws when denied: Nest answers 403 (or the policy's status).
   * `await user.authorize('update', post)`.
   */
  authorize<T extends PolicyTarget>(ability: AbilityFor<T>, model: T): Promise<void>
}

/** API tokens on the user model, like Laravel Sanctum's `HasApiTokens`. */
export interface HasApiTokens {
  /**
   * The user's API tokens (a relation): `await user.tokens().get()`, revoke one with
   * `await user.tokens().where('id', id).delete()`, all with `await user.tokens().delete()`.
   */
  tokens(): HasMany<PersonalAccessToken> & Scopes<PersonalAccessToken>
  /**
   * Makes an API token. `plainTextToken` is shown only now (the database keeps a hash):
   * `const { plainTextToken } = await user.createToken('my-phone', ['posts:read'])`.
   * Abilities default to `['*']` (everything).
   */
  createToken(
    name: string,
    abilities?: readonly string[],
    options?: CreateTokenOptions,
  ): Promise<NewAccessToken>
  /**
   * True when the request's token has the ability: `user.tokenCan('posts:read')`. Always true
   * for a user logged in with the session cookie (your own frontend), like Sanctum.
   */
  tokenCan(ability: string): boolean
  /** True when `tokenCan()` is false. */
  tokenCant(ability: string): boolean
  /** The token this request was authenticated with, or `null` (a session, or no request). */
  currentAccessToken(): PersonalAccessToken | null
}

/** How the current request's user logged in: with a token, or with the session cookie. */
const accessByUser = new WeakMap<object, { readonly token: PersonalAccessToken | null }>()

/** Notes how the request's user logged in (`token` for a Bearer token, `null` for a session). @internal */
export function setAccess(user: object, token: object | null) {
  accessByUser.set(user, { token: token as PersonalAccessToken | null })
}

type MakesRelations = {
  hasMany(related: unknown, foreignKey: string): { where(column: string, value: unknown): unknown }
}

const ModelBase = Model as unknown as abstract new (attributes?: object) => object

/** The user model base at run time: a model, plus the policy checks. */
abstract class AuthenticatableBase extends ModelBase {
  can(ability: string, model: unknown): Promise<boolean> {
    return check(this, ability, model).then((answer) => answer.allowed)
  }

  cannot(ability: string, model: unknown): Promise<boolean> {
    return check(this, ability, model).then((answer) => !answer.allowed)
  }

  inspect(ability: string, model: unknown): Promise<AuthorizationResponse> {
    return check(this, ability, model)
  }

  async authorize(ability: string, model: unknown): Promise<void> {
    ;(await check(this, ability, model)).authorize()
  }

  tokens() {
    return (this as unknown as MakesRelations)
      .hasMany(PersonalAccessToken, 'tokenableId')
      .where('tokenableType', tableName(this.constructor as never))
  }

  createToken(
    name: string,
    abilities: readonly string[] = ['*'],
    options: CreateTokenOptions = {},
  ) {
    return createAccessToken(this, name, abilities, options)
  }

  tokenCan(ability: string): boolean {
    const access = accessByUser.get(this)
    if (access === undefined) return false
    return access.token === null ? true : access.token.can(ability)
  }

  tokenCant(ability: string): boolean {
    return !this.tokenCan(ability)
  }

  currentAccessToken(): PersonalAccessToken | null {
    return accessByUser.get(this)?.token ?? null
  }
}

/**
 * A user model: `Authenticatable<'users'>` is `Model<'users'>` with the policy checks and API
 * tokens. A user model with a policy names it second, like any model:
 * `Authenticatable<'users', UserPolicy>`.
 */
export type Authenticatable<T extends TableName, Policy = never> = Model<T, Policy> &
  UserChecks &
  HasApiTokens

/** The `Authenticatable` class, used like `Model`: `class User extends Authenticatable<'users'>`. */
export interface AuthenticatableConstructor extends Omit<ModelConstructor, 'prototype'> {
  new <T extends string & KnownTable<T>, Policy = never>(
    attributes?: Partial<NewAttributes<T & TableName>>,
  ): Authenticatable<T & TableName, Policy>
}

/**
 * The base of the app's user model (like Laravel's `Illuminate\Foundation\Auth\User`): a model
 * with policy checks and API tokens. Its table needs `email`, `password` and `remember_token`.
 *
 * ```ts
 * export class User extends Authenticatable<'users'> {}
 *
 * await user.can('update', post) // true or false
 * await user.authorize('update', post) // throws when denied: 403
 * const { plainTextToken } = await user.createToken('my-phone')
 * ```
 */
export const Authenticatable = AuthenticatableBase as unknown as AuthenticatableConstructor
