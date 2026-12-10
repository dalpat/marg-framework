import { allowEveryone, FormRequest } from 'marg/http'
import { rule } from 'marg/validation'
import { Tag } from '../../models/Tag.js'
import { User } from '../../models/User.js'

export enum Kind {
  News = 'news',
  Blog = 'blog',
}

export class EveryRuleRequest extends FormRequest {
  authorize() {
    return allowEveryone()
  }

  rules() {
    return {
      name: rule.string().required().between(2, 20),
      email: rule.string().required().email().exists(User, 'email'),
      website: rule.string().url(),
      age: rule.integer().min(18).max(130),
      price: rule.number().between(0, 1000),
      agree: rule.boolean().required(),
      birthday: rule.date(),
      status: rule.string().in(['draft', 'published']),
      kind: rule.enum(Kind),
      level: rule.enum([1, 2, 3]),
      code: rule.string().regex(/^[A-Z]{3}$/),
      password: rule.string().min(8).confirmed(),
      nickname: rule.string().nullable(),
      tags: rule.array(rule.integer().exists(Tag, 'id')).max(2),
      users: rule.array(rule.object({ email: rule.string().required().email() })).min(1),
      address: rule.object({
        city: rule.string().required(),
        zip: rule.string().regex(/^\d{5}$/),
      }),
    }
  }
}
