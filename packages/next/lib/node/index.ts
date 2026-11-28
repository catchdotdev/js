import { init, log, identify } from '@catch.dev/core';

// For code that only ever runs on the server: route handlers, server actions,
// instrumentation.
export { init, identify, log };
export default { init, identify, log };
