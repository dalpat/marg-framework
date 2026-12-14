---
"marg": patch
---

- **One copy of Nest in linked apps.** In an app made by `marg new` from the Marg repo, every Nest
  exception (`NotFoundException`, `ForbiddenException`, …) answered 500. The app and Marg now share
  the app's copy of Nest. Apps you already have are fixed too, after `pnpm build` in the repo.
- **A controller parameter that nothing fills is an error.** `store(input: PostInput)` with an
  interface, `show(id: string)` without `@Param()` or a service as a method parameter was silently
  `undefined`. Now start-up and `marg build` stop, and say what to use.
- **`Validated<StorePostRequest>`** (from `marg/validation`): the type of a request class's checked
  data, for your services.
- `marg start` needs a new `marg build` after this update.
