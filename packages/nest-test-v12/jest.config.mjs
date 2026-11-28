import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configFor } from '../nest-test/jest.config.mjs';

// nest-test's own tests, against the NestJS this package depends on.
export default configFor(path.dirname(fileURLToPath(import.meta.url)), 12);
