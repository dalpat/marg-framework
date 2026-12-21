# Marg guide

Marg is a Laravel-inspired NestJS framework. Version **0.1 (beta)**.

Short pages. Read them in order the first time.

1. [Getting started](getting-started.md): make an app and run it
2. [Structure](structure.md): where things go
3. [Routing and controllers](routing-and-controllers.md)
4. [Requests and validation](requests-and-validation.md)
5. [Models and migrations](models-and-migrations.md)
6. [Auth and policies](auth-and-policies.md): login, tokens, who may do what
7. [Config, cache and log](config-cache-log.md)
8. [Frontend](frontend.md): React on the same URL, one deploy
9. [Errors](errors.md): one JSON shape, report and render hooks, APP_DEBUG
10. [Testing](testing.md)
11. [CLI](cli.md): every `marg` command
12. [Deployment](deployment.md)
13. [Upgrading to 0.3](upgrading.md): from 0.2.x

## The full reference

Every new app has `AGENTS.md` (and `CLAUDE.md`, which points to it). It lists every option of
this version, for you and for your AI agent. This guide is the friendly tour.

## Not built yet

- Queues, mail, events, scheduler, file storage

Built since 0.1: your own middleware, rate limits (`Throttle`) and CORS (`config/cors.ts`),
resource routes (`Route.apiResource()`), named routes and `route()`, route model binding
(`show(post: Post)`), error handling (one JSON shape, `createApp({ errors })`).
