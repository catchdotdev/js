# @catch.dev/express

[catch.dev](https://catch.dev) error tracking for Express.

```bash
npm install @catch.dev/express
```

```ts
import express from 'express';
import { Catch } from '@catch.dev/express';

Catch.init(process.env.CATCH_API_KEY, '1.4.2', 'production');

const app = express();
// ...your routes...

app.use(Catch.errorHandler); // after the routes, before your own error handler
app.use(yourErrorHandler);
```

The handler reports the error and passes it on unchanged: what the client is told stays
your app's decision. Each report carries the HTTP method and the route as you declared it
(`/users/:id`), never the address that was requested.

When the request has a W3C `traceparent` header, the report also carries its trace and the
caller's span: a page that sends `traceparent()` from Catch's browser SDK with its requests
then sees its own errors and your server's in one trace, and so does a service with
OpenTelemetry. See [Traces](https://www.npmjs.com/package/@catch.dev/core#traces) in `@catch.dev/core`.

An error that carries a 4xx status (`err.status` or `err.statusCode`, as errors from
`http-errors` and the body parsers do) is your app turning a request down. It is not
reported.

## The signed-in user

```ts
app.use((req, res, next) => {
  if (req.user) Catch.identify(res, req.user.id);
  next();
});
```

The id is kept for that request only and attached to an error reported while handling
it.

An uncaught exception outside a request is reported too, and the process then ends as it
would have without the SDK. See
[`@catch.dev/core`](https://www.npmjs.com/package/@catch.dev/core).

It loads with `import` and with `require()`, on Node 18 or later.

## License

Apache-2.0
