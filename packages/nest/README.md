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
app.useGlobalFilters(new CatchGlobalExceptionFilter(app));
```

The second form also takes the settings, for an app that does not keep them in the
environment: `new CatchGlobalExceptionFilter(app, { key, version, environment })`.

Installing the filter changes nothing a client sees. The filter is Nest's own: it
extends the built-in exception filter of the NestJS you have installed, and that is
what answers, through your app's HTTP adapter, with the status, body and headers it
always gives and the same line in your log. What the filter adds is the report:

| The response's status | Reported |
|---|---|
| below 500 (not found, not allowed, not valid, a redirect) | no |
| 500 or above | yes |

The report is made when the response has finished, by the status the client got. Two
kinds of request have no such status and are reported for what was thrown: a response
that had already begun (a handler that wrote half of it and then failed), and one
whose client had gone before the work failed.

Each report carries the HTTP method and the route as you declared it (`/users/:id`),
never the address that was requested.

## Beside exception filters of your own

Nest gives an exception to one filter: one bound to the route or the controller
(`@UseFilters()`) if it catches the exception, and otherwise the global filter that
was registered last among those that catch it. This filter catches everything, so
where it stands among your own global filters decides what it sees. It never decides
what your filters answer:

- **Your global filters registered before it** keep answering what they answer. When
  Nest hands this filter an exception that one of them catches, it hands the
  exception on to that filter, and reports it if the request ends as a server error.
- **Your global filters registered after it** are asked first, as Nest has it. What
  they answer never reaches this filter and is not reported. If one of them catches
  everything, this filter is never called at all, and says so once in your log.

So an app with a catch-all filter of its own registers this one last:

```ts
app.useGlobalFilters(new AllExceptionsFilter());
app.useGlobalFilters(new CatchGlobalExceptionFilter(app)); // after your own
```

Filters made with `useGlobalFilters()` count as registered after every `APP_FILTER`
provider, and providers in the order Nest reads your modules (the root module's
first).

For an exception that only a filter of yours sees (one bound with `@UseFilters()`, or
a global one registered after this one), report it from that filter:

```ts
import { reportException } from '@catch.dev/nest';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    reportException(exception, host);
    // ...your answer
  }
}
```

`reportException` follows the same rule as the filter (by the status the request ends
with), and reports a request once however many filters call it. It needs the SDK set
up: `CATCH_API_KEY` in the environment, or the filter registered as well.

## What it does not see

- An exception that a filter of your own answers, as above.
- A file or stream that fails after Nest has started sending it (`StreamableFile`):
  Nest deals with that itself, without asking any filter.
- WebSocket gateways. Nest does not run global filters for them.

In a GraphQL resolver, and in a microservice handler of a hybrid app, the filter
reports the error and leaves the answer to Nest, or to the global filter of yours that
would have had it. Neither has been tried against a running server.

Tested with NestJS 10, 11 and 12, on the Fastify and on the Express adapter: each route
of a test app is asked with the filter and without it, and the answers and the log
compared; the same again for apps with global filters of their own, in each order of
registering them.

It loads with `require()` (what `nest new` sets up) and with `import`, on Node 18 or
later. It needs `@nestjs/core` beside `@nestjs/common`, as every Nest app has.

## Without the app

`new CatchGlobalExceptionFilter(key, version, environment)`, with no app, is how this
package was first used, and it still works. The filter then has nothing of Nest's to
answer through, so it writes the answer itself. What is answered (the status, and how
much of an error is shown) is still decided by Nest's own filter. How it is written can
differ from your adapter in details: the headers of a route that had set its own
`Content-Type`, an exception with a status below 400, and a warning the adapters log.
Nor can it see your own global filters: registered after them, it answers in their
place. The filter says the first of these once in your app's log. Prefer one of the
two forms above.

`new CatchGlobalExceptionFilter(app.getHttpAdapter())` answers through the adapter, as
Nest's own filter does, and has the same blind spot for your own global filters.

## License

Apache-2.0
