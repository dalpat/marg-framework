# Auth and policies

Login is built in, the Laravel Sanctum way. One login for every client.

## Two kinds of clients

| Client                                      | How it logs in                        | Then sends                      |
| ------------------------------------------- | ------------------------------------- | ------------------------------- |
| **Your own frontend** (same site)           | `POST /api/login`                     | the session cookie (automatic)  |
| **API tools, mobile apps** (curl, Insomnia) | `POST /api/login` → `{ user, token }` | `Authorization: Bearer <token>` |

- `/api` uses cookies only for requests from your own site: `APP_URL`, localhost on `PORT`, or
  `STATEFUL_DOMAINS`. Everything else is stateless: cookies are ignored, no CSRF needed.
- `routes/web.ts` always uses cookies + CSRF.
- **When CSRF is checked:** every request that uses cookies (a `routes/web.ts` route, a Nest
  `@Post()` outside `/api`, or `/api` from your own site), with any method except `GET`, `HEAD`
  and `OPTIONS`, with or without a cookie. It runs before route middleware, request classes and
  the controller. It passes with the browser's `Sec-Fetch-Site: same-origin`, or an
  `X-XSRF-TOKEN` header that matches the `XSRF-TOKEN` cookie. Otherwise: 403 "CSRF token
  mismatch", and the route's middleware and controller never run. Nest's own `configure(consumer)`
  middleware runs before it, like Laravel's global middleware. An `Authorization: Bearer` header
  changes nothing here: only whether the request is from your own site decides.
- Calls from other servers (webhooks): see [Webhooks](#webhooks).

## The endpoints (your code)

`marg new` (`--auth=api`, the default) adds them as normal app code in
`src/http/controllers/AuthController.ts` and `TokenController.ts`:

| Route                       | What it does                                      |
| --------------------------- | ------------------------------------------------- |
| `POST /api/register`        | make the user and log in                          |
| `POST /api/login`           | `{ email, password, remember?, deviceName? }`     |
| `POST /api/logout`          | end the session (with a token: delete that token) |
| `GET /api/user`             | the logged-in user                                |
| `GET`/`POST /api/tokens`    | list / make API tokens                            |
| `DELETE /api/tokens/:token` | revoke a token                                    |

Login allows 5 tries a minute per email + IP (`RateLimiter.attempt`: counted before the password
is checked, so tries sent at the same time can't slip through). A wrong password is a 422.
Listing and revoking tokens needs the session or a token that can do everything (`*`).

## From an API tool

```bash
curl -X POST http://localhost:3000/api/login \
  -H 'content-type: application/json' \
  -d '{"email":"asha@example.com","password":"a-good-password"}'
# {"user":{…},"token":"1|Jjc6…"}

curl http://localhost:3000/api/user -H 'authorization: Bearer 1|Jjc6…'
```

The token's name is `deviceName`, or the client's name (like `Insomnia`).

## From your frontend

The starter's `api()` helper does it all: same-site cookie, and the `X-XSRF-TOKEN` header. The
page itself sets the `XSRF-TOKEN` cookie (like every Laravel web page), so the first `POST` works
in every browser, also those that send no `Sec-Fetch-Site` (plain HTTP on a host that is not
`localhost`, Safari before 16.4).

```ts
await api('/api/login', { body: { email, password } })
const user = await api<User>('/api/user')
```

### Frontend on another host (cookies across hosts)

A frontend on another host of the same site (like `app.example.com`, with the API on
`api.example.com`, or Vite on `localhost:5173`) can use the session cookie too. It needs three
settings on the API, all together:

```bash
# .env of the API
STATEFUL_DOMAINS=app.example.com        # its /api requests use the session cookie
CORS_ALLOWED_ORIGINS=https://app.example.com  # its pages may call /api
SESSION_DOMAIN=.example.com             # its JavaScript can read the XSRF-TOKEN cookie
```

```ts
// config/cors.ts
credentials: true, // the browser sends cookies to /api from the sites above
```

- `STATEFUL_DOMAINS` is a comma list of hosts, as the browser's `Origin` shows them: with the
  port when it is not 80 or 443 (`localhost:5173`), without it otherwise (`app.example.com`). A
  full URL (`https://app.example.com`) works too.
- Both hosts must be the same site (one domain, like `example.com`): browsers don't send the
  session cookie (`SameSite=lax`) to another site. For local work, `localhost` on two ports is
  one site; leave `SESSION_DOMAIN` unset there.
- The frontend sends every request with `credentials: 'include'` (axios: `withCredentials`).
- **Before its first `POST`**, it needs the CSRF cookie: send `GET /api/user` first (a guest gets
  401, but the answer sets the `XSRF-TOKEN` cookie). Then send that cookie's value as the
  `X-XSRF-TOKEN` header with every `POST`, `PUT`, `PATCH` and `DELETE`. Without it, the first
  `POST` (like `/api/login` or `/api/register`) gets 403 "CSRF token mismatch" and does nothing.

See [CORS](routing-and-controllers.md#cors) for the other CORS settings.

## Webhooks

Calls from other servers (Stripe, GitHub, a payment provider) have no browser and no CSRF token.

- **Best: put them in `routes/api.ts`.** `/api` is stateless for servers: no cookies, no CSRF.

  ```ts
  Route.post('/webhooks/stripe', [StripeWebhookController, 'handle']) // POST /api/webhooks/stripe
  ```

- **A path outside `/api`** (a provider wants `/stripe/webhook`): list it in `bootstrap/app.ts`.
  This works for `routes/web.ts` routes and Nest `@Controller()` routes alike, like Laravel's
  `except` list:

  ```ts
  export default createApp({ csrf: { except: ['stripe/*', 'webhooks/*'] } })
  ```

  `*` matches anything; a leading `/` makes no difference; the query string is not part of the
  path. `'*'` alone is refused at start-up: it would turn CSRF off for the whole app.
  `marg route:list` marks these routes `no CSRF`.
- **Always check the provider's signature** in the controller (like `Stripe-Signature`): anyone
  can call a webhook URL.
- A refused call that looks like a server's (no `Origin`, `Referer`, `Sec-Fetch-Site` or cookies)
  logs a warning that names the path and these two fixes. The answer stays the 403.

**Test it like a server, with `asApiClient()`.** The default test client acts like your own
browser page, so CSRF always passes for it, and a webhook test can pass while the real Stripe gets
403:

```ts
test('Stripe can call the webhook', async ({ app }) => {
  const answer = await app.asApiClient().postJson('/api/webhooks/stripe', { type: 'ping' })
  answer.assertOk()
})
```

## Protect routes

```ts
Route.group({ middleware: ['auth'] }, () => {
  Route.post('/posts', [PostController, 'store']) // guests: 401 {"message":"Unauthenticated."}
})
```

## The current user

```ts
import { Auth } from 'marg/auth'

Auth.user() // the User, or null
Auth.userOrFail() // the User (a guest gets 401)
Auth.id()
Auth.check()
Auth.isApiClient() // true for API tools and apps
await Auth.attempt(email, password, { remember: true })
await Auth.logout()
```

Passwords: `await Hash.make(password)`, `await Hash.check(password, hash)` (bcrypt).

## API tokens

```ts
const { plainTextToken } = await user.createToken('my-phone', ['posts:read'])
user.tokenCan('posts:read')
await user.tokens().delete() // revoke all
```

Only a SHA-256 hash is stored. `marg auth:prune-tokens` deletes expired ones.

## Policies: who may do what

```bash
marg make:policy PostPolicy --model=Post
```

```ts
// src/policies/PostPolicy.ts
import { deny } from 'marg/auth'

export class PostPolicy {
  viewAny(_user: User | null) {
    return true // `| null`: guests may too
  }

  update(user: User, post: Post) {
    return post.userId === user.id || deny('You do not own this post.')
  }
}

// src/models/Post.ts: the model names its policy
export class Post extends Model<'posts', PostPolicy> {}
```

Check it:

```ts
await user.can('update', post) // true or false
await authorize('update', post) // from marg/auth: throws 403 (or the policy's 404)
this.can('create', Post) // in a request class's authorize()
```

In a request class, `this.route('post')` is the post of the URL, the same one the controller gets
(route model binding loads it once, before `authorize()`; like Laravel's `$this->route('post')`):

```ts
// src/http/requests/UpdatePostRequest.ts
authorize() {
  return this.inspect('update', this.route('post')) // keeps the policy's deny('…') message
}

// src/http/controllers/PostController.ts
update(post: Post, request: UpdatePostRequest) {
  return post.update(request.validated())
}
```

It is typed from `routes/types.ts`: `this.route('pots')` is a TypeScript error. The controller
method must take the model (`post: Post`), so Marg loads it.

- A wrong ability name is a TypeScript error.
- Deny with `false`, `deny('message')` (403), `denyAsNotFound()` (404).
- Guests are denied unless the method takes `User | null`.
- No gates: for checks that are not about a model, add a method to `User` (like `isAdmin()`).

## Settings (`.env`)

- `APP_KEY`: signs the cookies. The app does not start without it (`marg key:generate`).
- `APP_URL`: your site. `STATEFUL_DOMAINS`: more sites that use cookies (comma list; see
  [Frontend on another host](#frontend-on-another-host-cookies-across-hosts)).
- `SESSION_DRIVER` (`database`), `SESSION_LIFETIME` (minutes), `BCRYPT_ROUNDS` (12).

Next: [Config, cache and log](config-cache-log.md)
