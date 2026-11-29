// Copies a test package's test files into the package this script is run from:
//
//   node ../../scripts/copy-tests.mjs ../nest-test/src src
//
// A test package named for a version (nest-test-v12, react-test-v19) runs its
// neighbour's tests against another version of the framework. The files are
// copied rather than shared because a file finds its imports from where it is:
// run from the neighbour's folder, the tests would load the neighbour's version
// of everything the framework itself depends on. The copy is not committed.
import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';

const [from, to] = process.argv.slice(2).map((dir) => path.resolve(dir));
if (!from || !to || from === to) throw new Error('usage: copy-tests.mjs <from> <to>');
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
