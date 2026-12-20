import type { StoreWidgetRequest } from '../requests/StoreWidgetRequest.js'

/** The request class is a parameter of a method the controllers below inherit. */
export abstract class BaseWidgetController {
  store(request: StoreWidgetRequest) {
    return { name: request.validated().name }
  }
}

export class GizmoController extends BaseWidgetController {}
