/**
 * The base class for controllers in `src/http/controllers`.
 *
 * ```ts
 * export class PostController extends Controller {
 *   index() {
 *     return { posts: [] }
 *   }
 * }
 * ```
 *
 * Marg finds every controller that extends this class, so you never list it in a Nest module.
 * Its routes come from the route files (`routes/api.ts`, `routes/web.ts`).
 */
export abstract class Controller {}
