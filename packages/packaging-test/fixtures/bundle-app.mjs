// An app as `bun build` makes one: the package is bundled into it, and what
// was made reports from wherever it runs.
import { init, log } from '@catch.dev/core';

init('bundled-key', '1.0.0', 'test', process.env.SINK);
console.log('handed: ' + (await log('reported from a bundle', 'bundle-app.mjs')));
setTimeout(() => {
  throw new Error('a crash in a bundle');
}, 10);
