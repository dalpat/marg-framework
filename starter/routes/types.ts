// The named routes of the app, from routes/api.ts and routes/web.ts (`marg route:types`).
// Generated: do not edit, and commit it. `marg serve` updates it when a route changes;
// `marg route:types --check` fails when it is out of date.

declare module 'marg/http' {
  interface RouteNames {
    login: { path: '/api/login'; parameters: never }
    logout: { path: '/api/logout'; parameters: never }
    register: { path: '/api/register'; parameters: never }
    'tokens.destroy': { path: '/api/tokens/:token'; parameters: 'token' }
    'tokens.index': { path: '/api/tokens'; parameters: never }
    'tokens.store': { path: '/api/tokens'; parameters: never }
    user: { path: '/api/user'; parameters: never }
  }
}

export {}
