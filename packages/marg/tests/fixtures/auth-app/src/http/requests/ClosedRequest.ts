import { FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

/** An async authorize() that says no: 403, and the rules never run. */
export class ClosedRequest extends FormRequest {
  async authorize() {
    await new Promise((resolve) => setTimeout(resolve, 5))
    return false
  }

  rules() {
    return { note: rule.string().required() }
  }
}
