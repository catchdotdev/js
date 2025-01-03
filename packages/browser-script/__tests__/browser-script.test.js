'use strict';

const browserScript = require('..');
const assert = require('assert').strict;

assert.strictEqual(browserScript(), 'Hello from browserScript');
console.info('browserScript tests passed');
