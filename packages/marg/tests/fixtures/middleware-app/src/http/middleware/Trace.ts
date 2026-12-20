import type { Next, Request } from 'marg/http'
import type { Visits } from '../../services/Visits.js'

/** The request's trace: each middleware's label, before the controller. */
export function traceOf(request: object): string[] {
  const traced = request as { trace?: string[] }
  traced.trace ??= []
  return traced.trace
}

/** Adds its label to the trace (before) and to the X-After header (after the controller). */
export class Trace {
  constructor(private readonly visits: Visits) {}

  async handle(request: Request, next: Next, label: string) {
    traceOf(request).push(label)
    this.visits.record(label)
    const response = await next()
    const after = response.headers['X-After']
    return response.header('X-After', after === undefined ? label : `${after},${label}`)
  }
}
