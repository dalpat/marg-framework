# Requests and validation

A request class says **who may** make the request and **what it must send**.

```bash
marg make:request StorePostRequest
```

```ts
// src/http/requests/StorePostRequest.ts
import { FormRequest } from 'marg/http'
import { rule } from 'marg/validation'
import { Post } from '../../models/Post.js'

export class StorePostRequest extends FormRequest {
  authorize() {
    return this.can('create', Post) // or allowEveryone(), authenticated()
  }

  rules() {
    return {
      title: rule.string().required().max(255).unique(Post, 'title'),
      body: rule.string().nullable(),
      tags: rule.array(rule.string()).max(5),
    }
  }
}
```

Use it by typing a controller parameter (no decorator):

```ts
store(request: StorePostRequest) {
  return Post.create({ ...request.validated(), userId: Auth.userOrFail().id })
}
```

The type must be a request class. An interface can't be used as a controller parameter: it is gone
when the app runs, so Marg can't see what to check. `store(input: PostInput)` stops start-up with a
message that says so. For the data without a request class, use Nest's `@Body()` (not checked).

## Pass the data to a service

`Validated<StorePostRequest>` is the type of the checked data, so you never write it twice:

```ts
// src/services/PostService.ts
import type { Validated } from 'marg/validation'
import type { StorePostRequest } from '../http/requests/StorePostRequest.js'
import { Post } from '../models/Post.js'
import type { User } from '../models/User.js'

export class PostService {
  create(author: User, input: Validated<StorePostRequest>) {
    return Post.create({ ...input, userId: author.id })
  }
}

// src/http/controllers/PostController.ts
store(request: StorePostRequest) {
  return this.posts.create(Auth.userOrFail(), request.validated())
}
```

## What happens

1. `authorize()` runs first. Not allowed: **403** "This action is unauthorized."
2. The input (JSON body + query string) is checked. Failure: **422**, Laravel's shape:

   ```json
   {
     "message": "The title field is required. (and 1 more error)",
     "errors": { "title": ["The title field is required."] }
   }
   ```

3. `request.validated()` is typed from `rules()`. It has **only** the fields the rules name.

## Rules

- Types: `rule.string()`, `integer()`, `number()`, `boolean()`, `date()` (gives a `Date`),
  `array(itemRule)`, `object({ … })`, `enum(['draft', 'published'])`.
- Then: `required()`, `nullable()`, `sometimes()` (for PATCH), `min`, `max`, `between`,
  `email`, `url`, `regex`, `in([...])`, `confirmed` (needs `passwordConfirmation`).
- Database: `unique(Post, 'title', { ignore: this.param('post') })`, `exists(User, 'id')`.
- A field may be missing unless `required()`. `null` needs `nullable()`.
- `'5'` and `'true'` sent as text become numbers and booleans.

## Messages

```ts
email: rule
  .string()
  .required()
  .message('Please give your :attribute.')
  .email()
  .label('email address')
```

- `.message(…)` changes the message of the rule just before it.
- `.label(…)` changes the field's name in every message.

## Inside a request class

`this.user()`, `this.route('post')` (the bound model, typed: see
[Route model binding](routing-and-controllers.md#route-model-binding)), `this.param('post')` (the
text), `this.header('user-agent')`, `this.ip()`, `this.can(…)`, `this.inspect(…)` (keeps a
policy's own message or 404).

## Validate anything else

```ts
import { validate } from 'marg/validation'

const input = await validate({ email: rule.string().required().email() }, someObject)
```

It throws `ValidationException` (422) when the input is wrong.

Next: [Models and migrations](models-and-migrations.md)
