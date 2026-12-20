// The named routes of the app, from routes/api.ts and routes/web.ts (`marg route:types`).
// Generated: do not edit, and commit it. `marg serve` updates it when a route changes;
// `marg route:types --check` fails when it is out of date.

declare module 'marg/http' {
  interface RouteNames {
    'admin.posts.index': { path: '/api/admin/posts'; parameters: never }
    'admin.posts.show': { path: '/api/admin/posts/:id'; parameters: 'id' }
    'cats.destroy': { path: '/api/cats/:cat'; parameters: 'cat' }
    'cats.index': { path: '/api/cats'; parameters: never }
    'comments.show': { path: '/api/comments/:comment'; parameters: 'comment' }
    'dogs.destroy': { path: '/api/dogs/:dog'; parameters: 'dog' }
    'dogs.index': { path: '/api/dogs'; parameters: never }
    'gizmos.store': { path: '/api/gizmos'; parameters: never }
    home: { path: '/'; parameters: never }
    links: { path: '/api/links'; parameters: never }
    'photos.create': { path: '/api/photos/create'; parameters: never }
    'photos.index': { path: '/api/photos'; parameters: never }
    'photos.show': { path: '/api/photos/:photo'; parameters: 'photo' }
    'posts.comments.index': { path: '/api/posts/:post/comments'; parameters: 'post' }
    'posts.comments.store': { path: '/api/posts/:post/comments'; parameters: 'post' }
    'posts.create': { path: '/api/posts/create'; parameters: never }
    'posts.destroy': { path: '/api/posts/:post'; parameters: 'post' }
    'posts.edit': { path: '/api/posts/:post/edit'; parameters: 'post' }
    'posts.index': { path: '/api/posts'; parameters: never }
    'posts.show': { path: '/api/posts/:post'; parameters: 'post' }
    'posts.store': { path: '/api/posts'; parameters: never }
    'posts.update': { path: '/api/posts/:post'; parameters: 'post' }
    'secrets.index': { path: '/api/secrets'; parameters: never }
  }
}

export {}
