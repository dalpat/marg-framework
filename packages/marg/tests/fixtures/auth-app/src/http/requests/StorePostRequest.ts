import { FormRequest } from 'marg/http'
import { rule } from 'marg/validation'
import { Post } from '../../models/Post.js'

export class StorePostRequest extends FormRequest {
  authorize() {
    return this.inspect('create', Post)
  }

  rules() {
    return {
      title: rule.string().required().max(255).unique(Post, 'title'),
      body: rule.string().nullable(),
      published: rule.boolean(),
    }
  }
}
