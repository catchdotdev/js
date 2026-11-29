# @catch.dev/nest

[catch.dev](https://catch.dev) error tracking for NestJS: a global exception filter.

```bash
npm install @catch.dev/nest
```

Set `CATCH_API_KEY` in the environment (and, if you like, `CATCH_VERSION` and
`CATCH_ENVIRONMENT`), and give Nest the filter. Either in a module:

```ts
import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';

@Module({
  providers: [{ provide: APP_FILTER, useClass: CatchGlobalExceptionFilter }],
})
export class AppModule {}
```

or where the app is created:

```ts
import { NestFactory } from '@nestjs/core';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';

const app = await NestFactory.create(AppModule);
app.useGlobalFilters(new CatchGlobalExceptionFilter(app.getHttpAdapter()));
```

The second form also takes the settings, for an app that does not keep them in the
environment:
`new CatchGlobalExceptionFilter(app.getHttpAdapter(), { key, version, environment })`.

Installing the filter changes nothing a client sees. The filter is Nest's own: it
extends the built-in exception filter of the NestJS you have installed, and that is
what answers, through your app's HTTP adapter, with the status, body and headers it
always gives and the same line in your log. What the filter adds is the report:

| The response's status | Reported |
|---|---|
| below 500 (not found, not allowed, not valid, a redirect) | no |
| 500 or above | yes |

The report is made when the response has finished, by the status the client got. A
response that had already begun when the error was thrown (a stream that failed
half-way) is always reported.

Each report carries the HTTP method and the route as you declared it (`/users/:id`),
never the address that was requested.

In a GraphQL resolver the filter reports the error and leaves the answer to Nest. It
has not been tried with microservice transports, and is not meant for WebSocket
gateways, which `useGlobalFilters` does not reach.

Tested with NestJS 10, 11 and 12, on the Fastify and on the Express adapter: each route
of a test app is asked with the filter and without it, and the answers compared.

It loads with `require()` (what `nest new` sets up) and with `import`, on Node 18 or
later. It needs `@nestjs/core` beside `@nestjs/common`, as every Nest app has.

## Without the adapter

`new CatchGlobalExceptionFilter(key, version, environment)`, with no adapter, is how
this package was first used, and it still works. The filter then has nothing of Nest's
to answer through, so it writes the answer itself. What is answered (the status, and
how much of an error is shown) is still decided by Nest's own filter. How it is written
can differ from your adapter in details: the headers of a route that had set its own
`Content-Type`, an exception with a status below 400, and a warning the adapters log.
The filter says so once in your app's log. Prefer one of the two forms above.

## License

Apache-2.0
