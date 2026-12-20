// The named routes of the app, from routes/api.ts and routes/web.ts (`marg route:types`).
// Generated: do not edit, and commit it. `marg serve` updates it when a route changes;
// `marg route:types --check` fails when it is out of date.

declare module 'marg/http' {
  interface RouteNames {
    'testing.link': { path: '/api/links/:post'; parameters: 'post' }
  }
}

export {}
