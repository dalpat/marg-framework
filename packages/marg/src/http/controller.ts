/**
 * An optional base class for controllers in `src/http/controllers`, like Laravel's `Controller`.
 * A plain class works too: any class used in a route file is a controller.
 *
 * ```ts
 * export class PostController extends Controller {
 *   index() {
 *     return { posts: [] }
 *   }
 * }
 * ```
 *
 * Marg finds every controller used in a route file (and every class in `src/http/controllers` that
 * extends this class or has Nest's `@Controller()`), so you never list it in a Nest module.
 * Its routes come from the route files (`routes/api.ts`, `routes/web.ts`).
 */
export abstract class Controller {}
