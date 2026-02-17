import { init, identify } from '@catch.dev/core/browser';

init();

(window as any).identify = identify;
