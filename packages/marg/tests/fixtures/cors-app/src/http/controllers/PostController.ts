export class PostController {
  index() {
    return { posts: [] }
  }

  store() {
    return { stored: true }
  }

  page() {
    return { page: true }
  }
}
