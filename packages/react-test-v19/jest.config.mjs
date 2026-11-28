import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configFor } from '../react-test/jest.config.mjs';

// react-test's own tests, against the React this package depends on.
export default configFor(path.dirname(fileURLToPath(import.meta.url)), 19);
