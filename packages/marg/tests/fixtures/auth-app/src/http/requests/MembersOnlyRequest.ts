import { authenticated, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

/** Any logged-in user; checked before the rules. */
export class MembersOnlyRequest extends FormRequest {
  authorize() {
    return authenticated()
  }

  rules() {
    return { note: rule.string().required() }
  }
}
