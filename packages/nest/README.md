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
environment: `new CatchGlobalExceptionFilter(app, { key, version, environment })`. It
takes a microservice made with `NestFactory.createMicroservice()` in place of the app
as well (`microservice.useGlobalFilters(new CatchGlobalExceptionFilter(microservice))`).
For a microservice connected to an HTTP app, see [Outside HTTP](#outside-http).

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
never the address that was requested. When the request has a W3C `traceparent` header,
the report also carries its trace and the caller's span (see [Traces](https://www.npmjs.com/package/@catch.dev/core#traces) in
`@catch.dev/core`), on Express and on Fastify. Outside HTTP (microservices, gateways,
GraphQL) a report carries no trace.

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
  everything, this filter is never called at all, and says so once in your log. (A
  request-scoped filter is always asked first, and one that catches everything is not
  noticed: nothing is said.)

So an app with a catch-all filter of its own registers this one last:

```ts
app.useGlobalFilters(new AllExceptionsFilter());
app.useGlobalFilters(new CatchGlobalExceptionFilter(app)); // after your own
```

Filters made with `useGlobalFilters()` count as registered after every `APP_FILTER`
provider, and providers in the order Nest reads your modules (the root module's
first).

The filter is meant to be global. Bound to a controller or a route with
`@UseFilters(CatchGlobalExceptionFilter)` it is asked before every global filter, and
hands on to yours in the same way. The other filters bound with `@UseFilters()` it
cannot see, and it answers in the place of those Nest asks after it: the ones named
before it in the same `@UseFilters()`, and, bound to a route, the ones bound to that
route's controller.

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
with), and reports a failure once however many filters call it: a request once, and
outside HTTP each exception once for each message (the handlers of one event share
its message, and each that fails is reported). Filters may call it whenever they like:
one that answers after an `await` may call it then. It needs the SDK set up:
`CATCH_API_KEY` in the environment, or the filter registered as well.

## What it does not see

- An exception that a filter of your own answers, as above.
- A file or stream that fails after Nest has started sending it (`StreamableFile`):
  Nest deals with that itself, without asking any filter.
- An error while the app is being created (a provider that throws, a database that
  cannot be reached). No filter sees it: Nest logs it and ends the process itself, and
  nothing is reported. Created with
  `NestFactory.create(AppModule, { abortOnError: false })`, the app throws the error to
  your `bootstrap()` instead. Left unhandled there, it ends the process as any crash
  does, and is reported if the SDK was set up before the app was: with this filter as
  an `APP_FILTER` provider (Nest makes it while it makes the app) and the key in the
  environment (`CATCH_API_KEY`). A filter made with `new` after `NestFactory.create()`
  comes too late for that error. To have it reported, add `@catch.dev/core` to your
  app's own dependencies (with pnpm an app can import only those) and call its
  `init()` before `NestFactory.create()`.
- A GraphQL field resolver (`@ResolveField()`) that fails, unless the GraphQL module
  runs filters for field resolvers. Nest runs none there by default, this one
  included: set `fieldResolverEnhancers: ['filters']` in `GraphQLModule.forRoot()`.
- WebSocket gateways, and a microservice connected to an HTTP app without
  `inheritAppConfig`: see below.

## Outside HTTP

In a microservice handler or a GraphQL resolver there is no status to go by. The filter
leaves the answer to Nest and reports what was thrown, unless it is an `RpcException`,
a `WsException` or an `HttpException` below 500: those are your app answering. (To a
microservice's client Nest answers an `HttpException` as an internal error all the
same. It is not reported; throw an `RpcException` there.) An error that a GraphQL
resolver throws on purpose (`GraphQLError`) is reported like any other.

Where a global filter of your own would have had the exception, it gets it, as for
HTTP. What a filter declared for that kind of exception answers
(`@Catch(PaymentDeclined)`) is your app answering, and is not reported. What a filter
that catches everything answers is reported as above. `reportException` in a filter of
your own reports either, each exception once for each message, also where this filter
has reported it already.

**A microservice connected to an HTTP app** (`app.connectMicroservice()`) has global
filters of its own, as Nest has it: the app's are not asked, this one included, and
nothing its handlers throw is reported. Connected with `inheritAppConfig` it shares the
app's global filters, this one among them:

```ts
app.connectMicroservice({ transport: Transport.TCP }, { inheritAppConfig: true });
```

Bound to a microservice's controller with `@UseFilters()` in such an app, the filter
reports and hands on to no global filter: it cannot tell whether the microservice
shares the app's.

**WebSocket gateways.** Nest runs no global filters for them, and takes whichever
filter is bound to a gateway as the answer. Do not bind this one there: the client
would no longer be sent its `exception` event. Report from a filter of your own that
extends Nest's `BaseWsExceptionFilter`, with `reportException`.

## Tested with

NestJS 10, 11 and 12, on the Fastify and on the Express adapter: each route of a test
app is asked with the filter and without it, and the answers and the log compared; the
same again for apps with global filters of their own, in each order of registering
them, and for a microservice (TCP) by itself and beside an HTTP app. GraphQL and
gateways are covered by unit tests only.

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

## Two copies of NestJS

An app can end up with a second copy of `@nestjs/core` beside this package (a linked
package, a workspace that did not hoist). Use `new CatchGlobalExceptionFilter(app)`
then: registered with `APP_FILTER`, Nest cannot hand the filter what it needs from the
other copy, and it says so in your log. Your app's `HttpException`s are answered as
what they are either way; the line Nest logs for an unexpected error comes from the
second copy's logger, not from the one your app configured.

## License

Apache-2.0
