// An Express 5 app with the error handler, as a program of its own, so that
// one app can run on Bun and on Node alike. It reports to the address in SINK,
// listens on a port of its own and says which on its first line.
import express from 'express';
import { Catch } from '@catch.dev/express';

Catch.init('test-key', '1.0.0', 'test', process.env.SINK);

const app = express();

// A signed-in user's request that fails.
app.get('/users/:id/orders', (req, res, next) => {
  Catch.identify(res, `user-${req.params.id}`);
  next(new Error('orders lookup failed'));
});
// Thrown in a handler, and rejected in an async one: Express 5 passes both on.
app.get('/thrown', () => {
  throw new Error('thrown in a handler');
});
app.get('/rejected', async () => {
  await null;
  throw new Error('rejected in an async handler');
});
// The app saying no: not an error to report.
app.get('/missing', (req, res, next) => {
  next(Object.assign(new Error('No such thing'), { status: 404 }));
});
app.get('/not-an-error', (req, res, next) => {
  next('something went wrong');
});
// A crash outside any request, after this one has been answered.
app.get('/crash', (req, res) => {
  res.json({ crashing: true });
  setTimeout(() => {
    throw new Error('the server crashed');
  }, 50);
});

app.use(Catch.errorHandler);

// The app's own error handler still decides what the client sees.
app.use((err, req, res, _next) => {
  res.status(err?.status ?? 500).json({ error: 'handled by the app' });
});

const server = app.listen(0, '127.0.0.1', () => {
  console.log(`listening on ${server.address().port}`);
});
