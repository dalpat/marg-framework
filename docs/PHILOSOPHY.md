# The Marg Philosophy

> Status: draft v0.1 · Date: 2026-12-05

Marg is not only a set of tools. It is **a way of thinking and working**.

_Marg_ means "the path" or "the way" in Hindi. Marg gives you one clear path to build web apps.
The path is laid on strong ground: **TypeScript, Node.js and NestJS**. We make building feel easy and pleasant, and we never fight the ground we stand on.

This document helps us decide **how** to build every feature. When a decision is hard, come back here.

---

## 1. Code should read like English

Code is read many more times than it is written, by people and by AI agents.

```ts
// good: you can read it out loud
await Cache.remember('posts', '10 minutes', () => Post.latest().get())

// not our style: correct, but you must decode it
await this.cacheManager.wrap(
  CACHE_KEYS.POSTS,
  () => this.repo.find({ order: { createdAt: 'DESC' } }),
  600_000,
)
```

- Choose clear names over short names.
- An API should describe **what** you want, not **how** it works inside.
- If an example in our docs needs a comment to explain it, the API is not good enough yet.

---

## 2. One clear way to do things

Convention over configuration. A new app works with **zero setup** (SQLite, sensible config, everything connected).

- Each common task has **one obvious way**: one folder, one command, one pattern.
- Configuration is for real differences between apps, not for basic decisions.
- One clear way helps beginners, teams and AI agents in the same way.

---

## 3. Batteries included

The common parts of a web app are **included and already connected**: routing, validation, models, auth, cache, config, testing and more.

- Developers build their product, not the plumbing.
- Our parts are designed together, so they fit together.
- Security-critical parts (auth, authorization, encryption) are never left for each project to build again.

---

## 4. Don't fight the platform

This is the most important rule. We build **on top of** TypeScript, Node.js and NestJS. We use what they do well, and we give it a nicer face.

### TypeScript

- **Types are our guardrails.** Strict mode is always on.
- Prefer APIs that types can check. `rule.string().required()` beats `'required|string'`, because the editor can check it.
- Model fields, relation names, config keys and route names are typed. A typo is an editor error, not a production bug.
- No `any` in public APIs.
- We do not copy PHP patterns that only work because PHP is dynamic.

### JavaScript and Node.js

- **`async` / `await` everywhere it is real.** The database, cache, mail and HTTP are async, so our APIs return Promises. We never fake sync code.
- **Respect the event loop.** Never block it. Slow or heavy work goes to queues and workers.
- **Use Node's built-in tools.** For example, request data (the current user, the current request) is stored with `AsyncLocalStorage`, so facades like `Auth.user()` work safely across many requests at the same time.
- **Use the normal ecosystem.** Standard npm packages, ES modules and normal TypeScript builds. No special compiler and no hidden code changes.

### NestJS

- **Nest's DI container is our container.** We do not build a second one. Facades are a readable door into Nest's container.
- **We build on Nest's parts:** modules, guards, pipes, interceptors, exception filters and the lifecycle. For example, our `auth` middleware is a Nest guard inside.
- **Every Nest package keeps working.** GraphQL, microservices, Swagger and any other Nest module can be added to a Marg app.
- **If Nest already does it well, we use it.** We add conventions and a better API on top. We do not replace it.

---

## 5. Safe by default

The easy way must also be the safe way.

- Every request must say **who is allowed** (`authorize()` is required).
- Only **validated** input reaches the model (`request.validated()`).
- Passwords and secrets are never shown in logs or JSON by mistake.
- Database values are always sent as parameters, never glued into SQL text.

---

## 6. Magic only when it is free

Magic is fine when it **only saves typing**. Magic is not fine when it **hides a cost or a risk**.

| Fine (saves typing)                        | Not fine (hides a cost)                        |
| ------------------------------------------ | ---------------------------------------------- |
| Auto-discovery of controllers and policies | Hidden database queries (lazy loading)         |
| Facades instead of long injection lists    | Hidden network calls                           |
| `make:` commands that create files         | Errors that are silently swallowed             |
| Sensible defaults in config                | Behaviour that changes depending on file order |

When something costs time, money or safety, the code must **show** it, for example `.with('author')`.

---

## 7. There is always a way out

The Laravel way is the default. **The Nest way is always allowed.**

- Decorators instead of route files: allowed.
- Constructor injection instead of facades: allowed.
- A hand-written Nest module next to the generated one: allowed.
- Raw SQL when you need it: allowed, and still safe.

Users should never feel trapped. If our conventions don't fit a case, they step down to Nest and keep working.

---

## 8. Built for people and for AI agents

More and more code is written and read by AI agents. What helps an agent also helps a person.

- One clear way to do things, so agents don't guess.
- Strict types, so mistakes show up right away.
- `make:` commands, so files are created the correct way.
- Docs that ship with the package, so agents read the docs for the exact installed version.
- `AGENTS.md` and skills in every new app.

---

## 9. Developer happiness

Building should feel good.

- **Fast feedback:** quick start, quick reload and quick tests. SQLite by default means no setup.
- **Helpful errors:** say what went wrong, where, and how to fix it.
- **Good docs with real examples**, written in simple English.
- **Small surprises only.** If a user is surprised, it should be a nice surprise.

---

## How to decide: a checklist for every new feature

Before adding an API, ask:

1. **Does it read like English?** Read the example out loud.
2. **Can TypeScript check it?** If not, can we change the API so it can?
3. **Does it use Nest and Node, or fight them?** If Nest already does it, build on top.
4. **Is the easy way also the safe way?**
5. **Does it hide a cost?** If yes, make the cost visible.
6. **Is there a way out to plain Nest?**
7. **Can an AI agent learn it from our docs and use it correctly the first time?**

If the answer to any question is "no", the design is not ready yet.
