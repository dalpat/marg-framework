import { Body, createParamDecorator, Param } from '@nestjs/common'
import type { StorePostRequest } from '../requests/StorePostRequest.js'

interface Input {
  title: string
}

/** The app's own Nest parameter decorator. */
const Language = createParamDecorator(() => 'hi')

/** A parameter decorator that is not Nest's (for a library that reads it). */
function Documented(): ParameterDecorator {
  return () => {}
}

/** A method decorator that calls the method with its own argument. */
function WithTeam(): MethodDecorator {
  return (_target, _name, descriptor: PropertyDescriptor) => {
    const method = descriptor.value
    descriptor.value = function (this: unknown) {
      return method.call(this, 'the team')
    }
  }
}

abstract class BaseController {
  inherited(@Param('id') id: string) {
    return { id }
  }
}

/** Every parameter here is fine. */
export class FineController extends BaseController {
  store(
    this: FineController,
    @Param('id') id: string,
    @Body() input: Input,
    @Language() language: string,
    request: StorePostRequest,
  ) {
    return { id, input, language, title: request.validated().title }
  }

  optional(
    search?: string,
    page = 1,
    input: Input | undefined = undefined,
    order?: Input,
    ...rest: string[]
  ) {
    return { search, page, input, order, rest }
  }

  orUndefined(search: string | undefined) {
    return { search: String(search) }
  }

  documented(@Documented() input: Input) {
    return { input: String(input) }
  }

  @WithTeam()
  wrapped(team: string) {
    return { team }
  }

  overloaded(id?: string): object
  overloaded(id: string, input: Input): object
  overloaded(@Param('id') id?: string, @Body() input?: Input) {
    return { id, input }
  }

  /** No route uses this one. */
  helper(input: Input) {
    return input
  }
}
