import { allowEveryone, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

export class StorePostRequest extends FormRequest {
  authorize() {
    return allowEveryone()
  }

  rules() {
    return { title: rule.string().required() }
  }
}
