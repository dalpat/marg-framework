# Auth and policies

Login is built in, the Laravel Sanctum way. One login for every client.

## Two kinds of clients

| Client                                      | How it logs in                        | Then sends                      |
| ------------------------------------------- | ------------------------------------- | ------------------------------- |
| **Your own frontend** (same site)           | `POST /api/login`                     | the session cookie (automatic)  |
| **API tools, mobile apps** (curl, Insomnia) | `POST /api/login` → `{ user, token }` | `Authorization: Bearer <token>` |

- `/api` uses cookies only for requests from your own site: `APP_URL`, localhost on `PORT`, or
  `STATEFUL_DOMAINS`. Everything else is stateless: cookies are ignored, no CSRF needed.
- `routes/web.ts` always uses cookies + CSRF. Another site can't log a browser in there: a login
  whose `Origin` (or `Referer`, or `Sec-Fetch-Site`) is another site needs the CSRF token.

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

The starter's `api()` helper does it all: same-site cookie, and the `X-XSRF-TOKEN` header.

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
  `POST /api/login` gets 403 "CSRF token mismatch".

See [CORS](routing-and-controllers.md#cors) for the other CORS settings.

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
