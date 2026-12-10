import { authenticated, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

export class StorePostRequest extends FormRequest {
  authorize() {
    return authenticated()
  }

  rules() {
    return {
      title: rule.string().required().max(255),
      body: rule.string().nullable(),
    }
  }
}
