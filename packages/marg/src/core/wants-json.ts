import type { IncomingMessage } from 'node:http'
import { apiPrefix } from './frontend.js'

/**
 * JSON or HTML: `/api` is always JSON. Elsewhere (routes/web.ts, Nest's controllers), JSON when
 * the client asks for it: an `Accept` with json, or `*` / no `Accept` from a client that is not a
 * browser (curl, Insomnia, a server). A browser gets the HTML page.
 */
export function wantsJson(
  request: Pick<IncomingMessage, 'url' | 'headers'> & { originalUrl?: string },
) {
  // Express matches paths without case: /API/posts reaches routes/api.ts too.
  const path = ((request.originalUrl ?? request.url ?? '/').split('?')[0] as string).toLowerCase()
  if (path === apiPrefix || path.startsWith(`${apiPrefix}/`)) return true
  const accept = (request.headers.accept ?? '').toLowerCase()
  if (accept.includes('json')) return true
  if (request.headers['x-requested-with'] === 'XMLHttpRequest') return true
  const first = accept.split(',')[0]?.split(';')[0]?.trim() ?? ''
  if (accept.trim() !== '' && first !== '*/*' && first !== '*') return false
  return !looksLikeBrowser(request)
}

/**
 * Every browser sends a `Mozilla/…` User-Agent; tools send their own (`curl/8.9`, `insomnia/12`).
 * (Not the Fetch Metadata headers: Node's fetch sends `Sec-Fetch-Mode` too.)
 */
function looksLikeBrowser(request: Pick<IncomingMessage, 'headers'>) {
  return (request.headers['user-agent'] ?? '').startsWith('Mozilla/')
}
