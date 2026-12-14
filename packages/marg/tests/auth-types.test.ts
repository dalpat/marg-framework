/**
 * The types of request classes and policy checks, as an app sees them. `pnpm test` type-checks
 * this file first; the functions below never run (they only need to compile).
 */
import { expect, expectTypeOf, test } from 'vitest'
import {
  type AbilityFor,
  Auth,
  type AuthorizationResponse,
  authorize,
  can,
} from '../src/auth/index.js'
import { FormRequest } from '../src/http/index.js'
import type { PolicyOf } from '../src/orm/index.js'
import { rule, type Validated, validate } from '../src/validation/index.js'
import type {
  EveryRuleRequest,
  Kind,
} from './fixtures/auth-app/src/http/requests/EveryRuleRequest.js'
import type { StorePostRequest } from './fixtures/auth-app/src/http/requests/StorePostRequest.js'
import type { UpdatePostRequest } from './fixtures/auth-app/src/http/requests/UpdatePostRequest.js'
import { Post } from './fixtures/auth-app/src/models/Post.js'
import { Tag } from './fixtures/auth-app/src/models/Tag.js'
import { User } from './fixtures/auth-app/src/models/User.js'
import type { PostPolicy } from './fixtures/auth-app/src/policies/PostPolicy.js'
import type UserPolicy from './fixtures/auth-app/src/policies/UserPolicy.js'

function validatedIsTypedFromRules(
  store: StorePostRequest,
  update: UpdatePostRequest,
  every: EveryRuleRequest,
) {
  // required → always there; not required → may be missing; nullable → may be null.
  expectTypeOf(store.validated()).toEqualTypeOf<{
    title: string
    body?: string | null
    published?: boolean
  }>()
  // PATCH: required().sometimes() may be missing, but is never empty when sent.
  expectTypeOf(update.validated()).toEqualTypeOf<{
    title?: string
    body?: string | null
    published?: boolean
  }>()

  const data = every.validated()
  expectTypeOf(data.name).toEqualTypeOf<string>()
  expectTypeOf(data.agree).toEqualTypeOf<boolean>()
  expectTypeOf(data.age).toEqualTypeOf<number | undefined>()
  expectTypeOf(data.birthday).toEqualTypeOf<Date | undefined>()
  expectTypeOf(data.status).toEqualTypeOf<'draft' | 'published' | undefined>()
  expectTypeOf(data.kind).toEqualTypeOf<Kind | undefined>()
  expectTypeOf(data.level).toEqualTypeOf<1 | 2 | 3 | undefined>()
  expectTypeOf(data.nickname).toEqualTypeOf<string | null | undefined>()
  expectTypeOf(data.tags).toEqualTypeOf<number[] | undefined>()
  expectTypeOf(data.users).toEqualTypeOf<{ email: string }[] | undefined>()
  expectTypeOf(data.address).toEqualTypeOf<{ city: string; zip?: string } | undefined>()
  // @ts-expect-error only the fields the rules name are there
  data.isAdmin

  // validated() fits the model: Post.create() takes it (with the fields it adds).
  return Post.create({ ...store.validated(), userId: 1 })
}

/** A service takes the checked data of a request class by name: no interface written twice. */
function validatedByName(
  input: Validated<StorePostRequest>,
  update: Validated<UpdatePostRequest>,
  request: StorePostRequest,
) {
  expectTypeOf(input).toEqualTypeOf<{
    title: string
    body?: string | null
    published?: boolean
  }>()
  expectTypeOf(input).toEqualTypeOf(request.validated())
  expectTypeOf(update.title).toEqualTypeOf<string | undefined>()
  // The controller passes it on as it is: `posts.create(user, request.validated())`.
  validatedByName(request.validated(), {}, request)
  // @ts-expect-error title is required
  validatedByName({ body: 'x' }, {}, request)
  // @ts-expect-error only request classes and rules have checked data
  expectTypeOf<Validated<User>>()
  return Post.create({ ...input, userId: 1 })
}

async function standaloneValidate(input: unknown) {
  const rules = { email: rule.string().required().email(), age: rule.integer().nullable() }
  expectTypeOf(await validate(rules, input)).toEqualTypeOf<Validated<typeof rules>>()
  expectTypeOf(await validate(rules, input)).toEqualTypeOf<{ email: string; age?: number | null }>()
}

function databaseRulesAreTyped() {
  rule.string().unique(Post, 'title')
  rule.string().unique(Post, 'title', { ignore: 5 })
  rule.integer().exists(Tag, 'id')
  // @ts-expect-error 'titel' is not a column of posts
  rule.string().unique(Post, 'titel')
  // @ts-expect-error booleans have no unique()
  rule.boolean().unique(Post, 'published')
  // @ts-expect-error max() takes a number
  rule.string().max('255')
}

// @ts-expect-error authorize() is required: a request class must say who may make it
class NoAuthorize extends FormRequest {
  rules() {
    return {}
  }
}

async function policyChecksAreTyped(user: User, post: Post) {
  expectTypeOf(await user.can('update', post)).toEqualTypeOf<boolean>()
  expectTypeOf(await user.cannot('delete', post)).toEqualTypeOf<boolean>()
  expectTypeOf(await user.can('create', Post)).toEqualTypeOf<boolean>()
  expectTypeOf(await user.inspect('update', post)).toEqualTypeOf<AuthorizationResponse>()
  expectTypeOf(user.authorize('update', post)).toEqualTypeOf<Promise<void>>()
  await authorize('view', post)
  await can('viewAny', Post)

  // @ts-expect-error 'updte' is not a method of PostPolicy
  await user.can('updte', post)
  // @ts-expect-error 'create' takes the class (Post), not a post
  await user.can('create', post)
  // @ts-expect-error 'update' takes a post, not the class
  await user.can('update', Post)
  // @ts-expect-error 'before' is not an ability
  await user.can('before', post)
  // @ts-expect-error Tag has no policy
  await user.can('update', new Tag())
  // @ts-expect-error Tag has no policy
  await authorize('create', Tag)
}

async function policyComesFromTheExtendsLine(user: User, other: User) {
  // `class Post extends Model<'posts', PostPolicy>`: known from the class and from a post.
  expectTypeOf<PolicyOf<Post>>().toEqualTypeOf<PostPolicy>()
  expectTypeOf<PolicyOf<Tag>>().toBeNever()
  // `class User extends Authenticatable<'users', UserPolicy>`: the same.
  expectTypeOf<PolicyOf<User>>().toEqualTypeOf<UserPolicy>()
  expectTypeOf<AbilityFor<User>>().toEqualTypeOf<'update'>()
  expectTypeOf<AbilityFor<Post>>().toEqualTypeOf<'view' | 'update' | 'delete'>()
  expectTypeOf<AbilityFor<typeof Post>>().toEqualTypeOf<'viewAny' | 'create'>()
  await user.can('update', other)
  // @ts-expect-error UserPolicy has no 'delete'
  await user.can('delete', other)
  // @ts-expect-error 'update' takes a user, not the class
  await user.can('update', User)
  // A post with relations loaded keeps its policy.
  const loaded = await Post.with('author').findOrFail(1)
  await user.can('update', loaded)
  // @ts-expect-error 'updte' is not a method of PostPolicy
  await user.can('updte', loaded)
  // Without a policy, the type error says what to do.
  expectTypeOf<
    AbilityFor<Tag>
  >().toEqualTypeOf<"This model has no policy. Name it second in the model's extends line: Model<'tags', MyPolicy>.">()
  expectTypeOf<
    AbilityFor<typeof Tag>
  >().toEqualTypeOf<"This model has no policy. Name it second in the model's extends line: Model<'tags', MyPolicy>.">()
}

function currentUserIsTheAppUser() {
  expectTypeOf(Auth.user()).toEqualTypeOf<User | null>()
  expectTypeOf(Auth.id()).toEqualTypeOf<number | null>()
}

test('the type checks above compile (pnpm test runs tsc first)', () => {
  expect(validatedIsTypedFromRules).toBeTypeOf('function')
  expect(standaloneValidate).toBeTypeOf('function')
  expect(validatedByName).toBeTypeOf('function')
  expect(databaseRulesAreTyped).toBeTypeOf('function')
  expect(NoAuthorize).toBeTypeOf('function')
  expect(policyChecksAreTyped).toBeTypeOf('function')
  expect(policyComesFromTheExtendsLine).toBeTypeOf('function')
  expect(currentUserIsTheAppUser).toBeTypeOf('function')
})

function loginAndTokensAreTyped(user: User, users: typeof User) {
  expectTypeOf(Auth.attempt('asha@example.com', 'secret', { remember: true })).toEqualTypeOf<
    Promise<boolean>
  >()
  expectTypeOf(Auth.login).parameter(0).toEqualTypeOf<User>()
  expectTypeOf(Auth.logout()).toEqualTypeOf<Promise<void>>()
  expectTypeOf(Auth.viaRemember()).toEqualTypeOf<boolean>()

  // API tokens: the tokens table comes from the starter's database/types.ts.
  const created = user.createToken('phone', ['posts:read'], { expiresAt: new Date() })
  expectTypeOf(created).resolves.toHaveProperty('plainTextToken').toEqualTypeOf<string>()
  expectTypeOf(user.tokenCan('posts:read')).toEqualTypeOf<boolean>()
  const token = user.currentAccessToken()
  expectTypeOf(token?.name).toEqualTypeOf<string | undefined>()
  expectTypeOf(token?.expiresAt).toEqualTypeOf<Date | null | undefined>()
  expectTypeOf(token?.can('posts:read')).toEqualTypeOf<boolean | undefined>()
  // The tokens relation is a typed query: a wrong column is an error.
  void user.tokens().where('name', 'phone').delete()
  // @ts-expect-error 'nmae' is not a column of personal_access_tokens
  void user.tokens().where('nmae', 'phone')
  void users.query().with('tokens')
}

test('login and token types compile', () => {
  expect(loginAndTokensAreTyped).toBeTypeOf('function')
})
