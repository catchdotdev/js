// A server that runs the app's own set-up code, as server rendering does. There
// is no page here, so nothing is shown and nothing is sent.
const warnings = [];
console.warn = (...args) => warnings.push(args.join(' '));

const { CatchDev } = require('@catch.dev/feedback');
// The set-up the README gives for sending through the app's own site.
CatchDev.start('test-key', { endpoint: '/feedback-proxy' });

console.log(JSON.stringify({ warnings }));
