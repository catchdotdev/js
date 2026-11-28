// A process can end up loading the package both ways: the app with import, one
// of its dependencies with require(), or the other way round. Both must be the
// same copy, or the access key set through one is unknown to the other and
// nothing is sent.
import { createRequire } from 'node:module';
import { init, log } from '@catch.dev/core';
import { Catch } from '@catch.dev/express';

const require = createRequire(import.meta.url);
const required = require('@catch.dev/core');
const requiredExpress = require('@catch.dev/express');

// The key is set through the copy loaded with require()...
required.init('key-set-through-require', '1.0.0', 'test', process.env.SINK);
// ...and the event is reported through the one loaded with import.
const accepted = await log('reported through import', 'app.js');
await new Promise((resolve) => setTimeout(resolve, 500));

console.log(
  JSON.stringify({
    accepted,
    sameInit: init === required.init,
    sameThroughExpress:
      Catch.init === init && requiredExpress.Catch.init === init,
  }),
);
process.exit(0);
