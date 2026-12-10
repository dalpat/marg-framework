import { FormRequest } from 'marg/http'
import { rule } from 'marg/validation'
import { Post } from '../../models/Post.js'

/** For PATCH: every field may be left out; a field that is sent is checked. */
export class UpdatePostRequest extends FormRequest {
  async authorize() {
    const post = await Post.findOrFail(Number(this.param('post')))
    return this.inspect('update', post)
  }

  rules() {
    return {
      title: rule
        .string()
        .required()
        .sometimes()
        .max(255)
        .unique(Post, 'title', { ignore: this.param('post') }),
      body: rule.string().nullable().sometimes(),
      published: rule.boolean().sometimes(),
    }
  }
}
