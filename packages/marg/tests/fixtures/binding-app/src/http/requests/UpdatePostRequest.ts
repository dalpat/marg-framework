import { FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

export class UpdatePostRequest extends FormRequest {
  authorize() {
    return this.inspect('update', this.route('post'))
  }

  rules() {
    return {
      title: rule
        .string()
        .required()
        .message(`A title for post ${this.route('post').id}, please.`)
        .max(255),
    }
  }
}
