import { init, identify } from '@tinycatch/core/browser';

init();

(window as any).identify = identify;
