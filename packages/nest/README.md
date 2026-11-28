# @catch.dev/nest

[catch.dev](https://catch.dev) error tracking for NestJS: a global exception filter.

```bash
npm install @catch.dev/nest
```

```ts
import { NestFactory } from '@nestjs/core';
import { CatchGlobalExceptionFilter } from '@catch.dev/nest';

const app = await NestFactory.create(AppModule);
app.useGlobalFilters(
  new CatchGlobalExceptionFilter(process.env.CATCH_API_KEY, '1.4.2', 'production'),
);
```

The filter answers a request as Nest does without it (the same status, body and
`Content-Type`) and adds a report for server errors:

| Thrown | The client gets | Reported |
|---|---|---|
| an `HttpException` below 500 (`NotFoundException`, a validation error, a redirect) | its status and body | no |
| an `HttpException` of 500 or above | its status and body | yes |
| an error that carries a `statusCode` (the body parsers throw these) | that status and the error's message | from 500 up |
| anything else | `500 {"statusCode":500,"message":"Internal server error"}` | yes |

The text of an unexpected error is not sent to the client. It goes to your app's log, as
it does without the filter, and to catch.dev. Each report carries the HTTP method and
the route as you declared it (`/users/:id`), never the address that was requested.

In a GraphQL resolver the filter reports the error and leaves the answer to Nest. It
has not been tried with microservice transports, and is not meant for WebSocket
gateways, which `useGlobalFilters` does not reach.

Tested with NestJS 10: against the same app without the filter on the Fastify adapter,
and against an Express response in unit tests.

The package is an ES module. A CommonJS project (the NestJS default) can `require()` it
on Node 22.12 or later.

## License

Apache-2.0
