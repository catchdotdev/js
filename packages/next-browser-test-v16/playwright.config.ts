// next-browser-test's own tests, against a copy of its app built with the
// Next.js and React this package depends on.
import config from '../next-browser-test/playwright.other-versions.config';

// What this package's app is built with: a test checks it.
process.env.EXPECTED_NEXT_MAJOR = '16';
process.env.EXPECTED_REACT_MAJOR = '19';

export default config;
