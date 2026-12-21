import { check } from '../auth/checks.js'
import { currentUser } from '../auth/current-user.js'
import { type AuthorizationResponse, toResponse } from '../auth/responses.js'
import type { AbilityFor, CurrentUser, PolicyTarget } from '../auth/types.js'
import type { Rules, ValidatedRules } from '../validation/rules.js'
import { validate } from '../validation/validate.js'
import { boundModel, type RouteModelArgument, type RouteModelOf } from './route-models.js'
import type { RouteModelName } from './route-url.js'

/** What `authorize()` gives: `true` allows; `false`, `undefined`, `null` or a denial deny. */
export type Authorization = boolean | AuthorizationResponse | null | undefined

/** The HTTP request, as a request class sees it (it is Express's request). */
interface IncomingRequest {
  readonly body?: unknown
  readonly query?: unknown
  readonly params?: Readonly<Record<string, string | undefined>>
  readonly user?: unknown
  readonly ip?: string | undefined
  header?(name: string): string | undefined
}

interface RequestState {
  readonly request: IncomingRequest
  validated?: unknown
}

const state: unique symbol = Symbol('marg.formRequest')
/** The request a request class is being made for (see `resolveFormRequest`). */
let making: IncomingRequest | undefined

/**
 * A request class: who may make the request (`authorize()`) and what it must send (`rules()`),
 * like Laravel's form requests. Give it as the type of a controller method's parameter, and Marg
 * checks the request before the method runs:
 *
 * ```ts
 * // src/http/requests/StorePostRequest.ts
 * export class StorePostRequest extends FormRequest {
 *   authorize() {
 *     return this.can('create', Post)
 *   }
 *
 *   rules() {
 *     return {
 *       title: rule.string().required().max(255).unique(Post, 'title'),
 *       body: rule.string().nullable(),
 *     }
 *   }
 * }
 *
 * // src/http/controllers/PostController.ts
 * store(request: StorePostRequest) {
 *   return Post.create({ ...request.validated(), userId: Auth.id() })
 * }
 * ```
 *
 * 1. `authorize()` runs first: when it does not allow, Nest answers 403 "This action is
 *    unauthorized." (or the denial's message and status), and nothing is validated.
 * 2. Then the input (the JSON body and the query string) is checked against `rules()`. When it
 *    fails, Nest answers 422 with Laravel's JSON: `{ message, errors }`.
 * 3. The controller gets the request; `validated()` has only the fields the rules name.
 */
export abstract class FormRequest {
  /** @internal */
  readonly [state]: RequestState | undefined

  constructor() {
    this[state] = making === undefined ? undefined : { request: making }
  }

  /**
   * Who may make this request. Required, so every request says it. Return `true` for everyone
   * (`allowEveryone()`), `authenticated()` for any logged-in user, or a policy check
   * (`this.can('update', post)`). It may be async.
   */
  abstract authorize(): Authorization | Promise<Authorization>

  /** What the request must send: `{ title: rule.string().required().max(255) }`. */
  abstract rules(): Rules

  /** The validated data: only the fields `rules()` names, with the types the rules give. */
  validated(): ValidatedRules<ReturnType<this['rules']>> {
    const validated = this.state().validated
    if (validated === undefined) {
      throw new Error(
        `${this.constructor.name}.validated() was called before the request was validated.`,
      )
    }
    return validated as ValidatedRules<ReturnType<this['rules']>>
  }

  /** The user making the request, or `null` for a guest. */
  user(): CurrentUser | null {
    return (this.state().request.user ?? null) as CurrentUser | null
  }

  /**
   * The model route model binding loaded for a route parameter, like Laravel's
   * `$this->route('post')`: for `update(post: Post, request: UpdatePostRequest)` on
   * `/posts/:post`, the same `Post` the controller gets (loaded once). Typed from
   * `routes/types.ts`. Use it in `authorize()` and `rules()`:
   *
   * ```ts
   * authorize() {
   *   return this.can('update', this.route('post'))
   * }
   * ```
   */
  route<const TName extends RouteModelName | (string & {})>(
    name: RouteModelArgument<TName>,
  ): RouteModelOf<TName> {
    const who = `${this.constructor.name}: this.route('${name}')`
    return boundModel(this.state().request, name, who) as RouteModelOf<TName>
  }

  /** A route parameter, as text: `this.param('post')` for `/posts/:post`. */
  param(name: string): string {
    const value = this.state().request.params?.[name]
    if (value === undefined) {
      throw new Error(`The route of ${this.constructor.name} has no parameter ':${name}'.`)
    }
    return value
  }

  /** A header's value, or `undefined`. */
  header(name: string): string | undefined {
    return this.state().request.header?.(name)
  }

  /** The client's IP address (Express's `request.ip`), like Laravel's `$request->ip()`. */
  ip(): string {
    return this.state().request.ip ?? ''
  }

  /** True when the user (a guest too) may do it: `return this.can('update', post)`. */
  can<T extends PolicyTarget>(ability: AbilityFor<T>, model: T): Promise<boolean>
  async can(ability: string, model: unknown): Promise<boolean> {
    return (await check(this.user(), ability, model)).allowed
  }

  /** True when the user may not do it. */
  cannot<T extends PolicyTarget>(ability: AbilityFor<T>, model: T): Promise<boolean>
  async cannot(ability: string, model: unknown): Promise<boolean> {
    return !(await check(this.user(), ability, model)).allowed
  }

  /**
   * The policy's whole answer. Return it from `authorize()` to keep the policy's message and
   * status (`deny('…')`, `denyAsNotFound()`): `return this.inspect('update', post)`.
   */
  inspect<T extends PolicyTarget>(ability: AbilityFor<T>, model: T): Promise<AuthorizationResponse>
  inspect(ability: string, model: unknown): Promise<AuthorizationResponse> {
    return check(this.user(), ability, model)
  }

  private state(): RequestState {
    const current = this[state]
    if (current === undefined) {
      throw new Error(
        `${this.constructor.name} was not made by Marg. Give it as the type of a controller ` +
          `method's parameter: \`store(request: ${this.constructor.name})\`.`,
      )
    }
    return current
  }
}

/** A request class (not abstract): `StorePostRequest`. */
export type FormRequestClass = new () => FormRequest

/** For public routes: `authorize() { return allowEveryone() }`. */
export function allowEveryone(): true {
  return true
}

/** Any logged-in user may make the request: `authorize() { return authenticated() }`. */
export function authenticated(): boolean {
  return currentUser() !== null
}

/**
 * Makes the request class for an HTTP request: checks `authorize()`, then validates the input.
 * Throws Nest's exceptions (403, 422…), so Nest answers. @internal
 */
export async function resolveFormRequest(
  requestClass: FormRequestClass,
  request: IncomingRequest,
): Promise<FormRequest> {
  making = request
  let formRequest: FormRequest
  try {
    formRequest = new requestClass()
  } finally {
    making = undefined
  }
  toResponse(await formRequest.authorize()).authorize()
  const requestState = formRequest[state] as RequestState
  requestState.validated = await validate(formRequest.rules(), inputOf(request))
  return formRequest
}

/** The input to validate: the query string and the JSON body (the body wins), like Laravel. */
function inputOf(request: IncomingRequest): Record<string, unknown> {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  return {
    ...(isObject(request.query) ? request.query : {}),
    ...(isObject(request.body) ? request.body : {}),
  }
}
