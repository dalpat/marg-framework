import { FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

export class StoreThingRequest extends FormRequest {
  authorize() {
    return this.header('x-may') === 'yes'
  }

  rules() {
    return { title: rule.string().required() }
  }
}
