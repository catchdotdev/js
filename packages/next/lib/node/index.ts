import { init, log, identify, traceparent } from '@catch.dev/core';

// For code that only ever runs on the server: route handlers, server actions,
// instrumentation.
export { init, identify, log, traceparent };
export default { init, identify, log, traceparent };
