'use strict';

const sharedBrowser = require('..');
const assert = require('assert').strict;

assert.strictEqual(sharedBrowser(), 'Hello from sharedBrowser');
console.info('sharedBrowser tests passed');
