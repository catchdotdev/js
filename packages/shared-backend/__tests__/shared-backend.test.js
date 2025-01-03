'use strict';

const sharedBackend = require('..');
const assert = require('assert').strict;

assert.strictEqual(sharedBackend(), 'Hello from sharedBackend');
console.info('sharedBackend tests passed');
