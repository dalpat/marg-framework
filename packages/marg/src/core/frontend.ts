import { existsSync, readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join, sep } from 'node:path'
import type { INestApplication } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { builtFrontendPage, frontendBuildFolder, frontendPage } from '../vite/index.js'

/**
 * How the app answers page requests that no route takes (`GET /dashboard` from a browser):
 * - `build` (default): with the built page (`public/build/index.html`, from `marg build`);
 * - `vite`: `marg dev` answers them with Vite's page; the app only marks them (see
 *   {@link frontendPageHeader}).
 */
export type FrontendMode = 'build' | 'vite'

/** The path prefix of the routes in `routes/api.ts`. */
export const apiPrefix = '/api'

/** `marg dev`: the app's answer to a page request carries this header; Vite then sends the page. */
export const frontendPageHeader = 'x-marg-frontend-page'

/** Hashed files (`public/build/assets/app-3f9a1c.js`) never change: browsers keep them a year. */
const hashedFiles = `${join(frontendBuildFolder, 'assets')}${sep}`

/**
 * Serves the frontend, like a Laravel app behind its web server:
 * - files in `public/` are served as they are (before the routes), the hashed files in
 *   `public/build/assets/` with a long cache;
 * - a page request that no route takes gets the page, so client-side routing works. A page
 *   request is a GET (or HEAD) that accepts HTML and is not under `/api`. Anything else (an
 *   unknown `/api/...`, a POST) stays Nest's JSON 404.
 */
export function serveFrontend(
  nest: INestApplication,
  appFolder: string,
  mode: FrontendMode,
  warn: (message: string) => void,
  /** Adds the session and XSRF-TOKEN cookies to a page answer. */
  onPage?: (request: IncomingMessage, response: ServerResponse) => void,
) {
  const publicFolder = join(appFolder, 'public')
  if (existsSync(publicFolder)) {
    const hashed = join(appFolder, hashedFiles)
    ;(nest as NestExpressApplication).useStaticAssets(publicFolder, {
      index: false,
      redirect: false,
      setHeaders: (response, file) => {
        if (file.startsWith(hashed)) {
          response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        }
      },
    })
  }

  let answerPage: ((request: IncomingMessage, response: ServerResponse) => void) | undefined
  if (mode === 'vite') {
    answerPage = (request, response) => {
      onPage?.(request, response)
      response.statusCode = 200
      response.setHeader(frontendPageHeader, '1')
      response.end()
    }
  } else if (existsSync(join(appFolder, builtFrontendPage))) {
    const page = readFileSync(join(appFolder, builtFrontendPage))
    answerPage = (request, response) => {
      onPage?.(request, response)
      response.statusCode = 200
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      // The page names the hashed files of this build, so browsers must ask for it each time.
      response.setHeader('Cache-Control', 'no-cache')
      response.end(page)
    }
  } else if (existsSync(join(appFolder, frontendPage))) {
    warn(
      `The frontend is not built (no ${builtFrontendPage}), so pages get 404. ` +
        'Run `marg build` (or `marg dev` while you work on it).',
    )
  }
  // Nest's "no route" handler runs only when no route took the request: pages go in front of it.
  const adapter = nest.getHttpAdapter()
  const setNotFoundHandler = adapter.setNotFoundHandler?.bind(adapter)
  if (answerPage === undefined || setNotFoundHandler === undefined) return
  const answer = answerPage
  adapter.setNotFoundHandler = (handler, ...rest) =>
    setNotFoundHandler(
      (request: IncomingMessage, response: ServerResponse, next: () => void) =>
        isPageRequest(request) ? answer(request, response) : handler(request, response, next),
      ...rest,
    )
}

/** A GET (or HEAD) from a browser that wants HTML, not under `/api`. */
export function isPageRequest(request: IncomingMessage) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false
  if (!(request.headers.accept ?? '').includes('text/html')) return false
  const path = (request.url ?? '/').split('?')[0] as string
  return path !== apiPrefix && !path.startsWith(`${apiPrefix}/`)
}
