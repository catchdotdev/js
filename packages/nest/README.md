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

Installing the filter changes nothing a client sees: a request is answered as Nest
answers it without the filter, with the same status, body and headers, and your app's
log gets the same line. What the filter adds is the report:

| Nest's answer | Reported |
|---|---|
| a status below 500 (not found, not allowed, not valid, a redirect) | no |
| 500 or above | yes |

On NestJS 11.2 and later the answer is Nest's own doing: the filter hands each
exception back to Nest, which answers it with its built-in filter. Earlier versions
ignore what a filter hands back, so there the filter answers as NestJS 10's built-in
filter does.

Each report carries the HTTP method and the route as you declared it (`/users/:id`),
never the address that was requested.

In a GraphQL resolver the filter reports the error and leaves the answer to Nest. It
has not been tried with microservice transports, and is not meant for WebSocket
gateways, which `useGlobalFilters` does not reach.

Tested with NestJS 10, 11 and 12, on the Fastify and on the Express adapter: each route
of a test app is asked with the filter and without it, and the answers compared.

It loads with `require()` (what `nest new` sets up) and with `import`, on Node 18 or
later.

## License

Apache-2.0
