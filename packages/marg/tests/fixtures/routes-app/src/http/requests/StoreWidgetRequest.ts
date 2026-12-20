import { allowEveryone, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

export class StoreWidgetRequest extends FormRequest {
  authorize() {
    return allowEveryone()
  }

  rules() {
    return {
      name: rule.string().required(),
    }
  }
}
