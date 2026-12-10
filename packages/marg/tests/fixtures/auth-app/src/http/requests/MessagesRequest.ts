import { allowEveryone, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

/** Custom messages and labels. */
export class MessagesRequest extends FormRequest {
  authorize() {
    return allowEveryone()
  }

  rules() {
    return {
      title: rule.string().required().message('Please enter a :attribute.').max(5),
      email: rule
        .string()
        .required()
        .email()
        .message('That is not an :attribute.')
        .label('email address'),
      teamName: rule.string().required(),
    }
  }
}
