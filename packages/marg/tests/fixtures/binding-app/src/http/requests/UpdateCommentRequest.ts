import { FormRequest } from 'marg/http'
import { rule } from 'marg/validation'

export class UpdateCommentRequest extends FormRequest {
  /** The post of the URL is loaded too, though the controller takes only the comment. */
  authorize() {
    return this.route('comment').postId === this.route('post').id
  }

  rules() {
    return { body: rule.string().required() }
  }
}
