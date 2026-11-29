// Runs several thousand small programs twice, with this package and without
// it, and says where the two runs differ.
//
// The rule the Node build is held to: a process that hits an error nobody
// handled does what it would have done without the package, a moment later.
// The tests in __tests__/crash.test.ts each pin one case of that. This goes
// wide instead: every way of failing, crossed with every kind of listener an
// app may have, in every mode Node can be started in. It found most of what
// those tests now pin. What it does not have, it does not find: a program
// that fails as it starts was missing here until a reviewer wrote one, and so
// was one whose `Promise` is a promise library's.
//
// Not part of `yarn test`: it starts about ten thousand processes and takes a
// few minutes. Run it after a change to lib/node/init.ts:
//
//   corepack yarn workspace @catch.dev/core build
//   corepack yarn workspace @catch.dev/core-node-test sweep
//
// It ends with exit code 1 if a case differs in a way the README does not name.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = pathToFileURL(path.resolve(here, '../core/dist/node/index.js')).href;
const dir = mkdtempSync(path.join(tmpdir(), 'catchdev-sweep-'));

// Where the reports go: answered at once, and not looked at.
const sink = http.createServer((request, response) => {
  request.resume();
  request.on('end', () => response.writeHead(200).end());
});
await new Promise((resolve) => sink.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${sink.address().port}`;

function run(script, flags) {
  const file = path.join(dir, `c-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(file, script);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...flags, file], {
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    const stuck = setTimeout(() => child.kill('SIGKILL'), 8000);
    child.on('close', (code, signal) => {
      clearTimeout(stuck);
      resolve({ code, signal, out, err });
    });
  });
}

// What is thrown or rejected with.
const reasons = {
  error: `new Error('E')`,
  string: `'a string'`,
  object: `{ a: 1 }`,
  nothing: `undefined`,
};

// How it goes wrong.
const triggers = {
  throw: (r) => `setTimeout(() => { throw ${r}; }, 20);`,
  reject: (r) => `setTimeout(() => { Promise.reject(${r}); }, 20);`,
  rejectTwice: (r) => `setTimeout(() => { Promise.reject(${r}); Promise.reject(${r}); }, 20);`,
  asyncThrow: (r) => `setTimeout(async () => { throw ${r}; }, 20);`,
  // A promise library's own rejection: it tells the process itself, and prints
  // when nobody listened. (Its promises say they are "Promise", as zone.js's do.)
  library: (r) =>
    `class LibraryPromise { get [Symbol.toStringTag]() { return 'Promise'; } then() {} }\n` +
    `setTimeout(() => { const heard = process.emit('unhandledRejection', ${r}, new LibraryPromise()); console.log('heard ' + heard); if (!heard) console.error('Unhandled rejection (library)'); }, 20);`,
  rejectThenThrow: (r) => `setTimeout(() => { Promise.reject(${r}); throw ${r}; }, 20);`,
  rejectLaterHandled: (r) =>
    `setTimeout(() => { const p = Promise.reject(${r}); setTimeout(() => p.catch(() => console.log('caught late')), 5); }, 20);`,
  // The global Promise is a promise library's (zone.js makes it so, and so
  // does an app that sets Bluebird as the global one). The library deals with
  // the rejections of its own promises; an async function's is still Node's.
  libraryIsThePromise: (r) =>
    `const Native = Promise;\n` +
    `globalThis.Promise = class LibraryPromise extends Native { static reject(reason) { const promise = super.reject(reason); promise.catch(() => {}); console.error('Unhandled rejection (library)'); return promise; } };\n` +
    `setTimeout(async () => { throw ${r}; }, 20);`,
  // The program fails as it starts. Node raises that as a rejection, in every
  // mode and with whatever was thrown, without its handling of rejections.
  failsAtTheTop: (r) => `throw ${r};`,
  rejectsAtTheTop: (r) => `await Promise.reject(${r});`,
};
// These two go last in the program: nothing after them runs.
const last = new Set(['failsAtTheTop', 'rejectsAtTheTop']);

// What the app listens for.
const text = `(e && e.message || String(e)).slice(0, 40)`;
const said = (letter) => `(e, origin) => console.log('${letter} ' + ${text} + ' ' + (origin ?? ''))`;
const listeners = {
  none: ``,
  onException: `process.on('uncaughtException', ${said('L')});`,
  onceException: `process.once('uncaughtException', ${said('L')});`,
  onRejection: `process.on('unhandledRejection', (e) => console.log('R ' + ${text}));`,
  onceRejection: `process.once('unhandledRejection', (e) => console.log('R ' + ${text}));`,
  both: `process.on('uncaughtException', ${said('L')}); process.on('unhandledRejection', (e) => console.log('R ' + ${text}));`,
  rejectionRethrows: `process.on('unhandledRejection', (e) => { throw e; });`,
  rejectionExits: `process.on('unhandledRejection', () => process.exit(7));`,
  exceptionExits: `process.on('uncaughtException', () => process.exit(8));`,
  monitor: `process.on('uncaughtExceptionMonitor', (e, origin) => console.log('M ' + origin));`,
  exitEvent: `process.on('exit', (code) => console.log('exit event ' + code));`,
  prependOnceRejection: `process.prependOnceListener('unhandledRejection', (e) => console.log('P ' + ${text}));`,
  capture: `process.setUncaughtExceptionCaptureCallback((e) => console.log('C ' + ${text}));`,
  // What a test runner does: pass the rejection on to whoever else listens.
  runner:
    `function runner(reason, promise) { process.removeListener('unhandledRejection', runner); try { console.log('others ' + process.emit('unhandledRejection', reason, promise)); } finally { process.on('unhandledRejection', runner); } }\n` +
    `process.on('unhandledRejection', runner);`,
  rejectionHandled: `process.on('rejectionHandled', () => console.log('H'));`,
  warning: `process.on('warning', (w) => console.log('W ' + w.name));`,
};

const modes = [
  '',
  '--unhandled-rejections=throw',
  '--unhandled-rejections=strict',
  '--unhandled-rejections=warn',
  '--unhandled-rejections=warn-with-error-code',
  '--unhandled-rejections=none',
];
// The app's listeners, added before init() or after it.
const places = ['before', 'after'];

const tail = `setTimeout(() => console.log('alive at 250'), 250); setTimeout(() => {}, 300);`;

/** What a run printed to stderr, without what differs from one run to the next. */
function steady(err) {
  const lines = err
    .replace(/\(node:\d+\)/g, '(node)')
    .replace(/c-[a-z0-9]+\.mjs:\d+:\d+/g, 'c.mjs')
    .split('\n');
  const kept = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Named in the README: the line of source Node shows above an error is
    // the one it was last thrown from.
    if (/^(file:|\/|node:)\S*:\d+$/.test(line.trim())) {
      i += 1;
      continue;
    }
    if (/^Node\.js v/.test(line) || line.trim() === '' || /^\s*\^+\s*$/.test(line)) continue;
    kept.push(line);
  }
  return kept.join('\n');
}

// Named in the README: a listener for the monitor event sees a crash that was
// held back twice.
const withoutSecondSighting = (out) =>
  out
    .split('\n')
    .filter((line, at, all) => !(/^M /.test(line) && all[at - 1] === line))
    .join('\n');

// Named in the README: in "strict" mode Node goes on to print its warning
// about a rejection whose crash was held back.
const withoutWarnings = (err) =>
  err
    .split('\n')
    .filter((line) => !/UnhandledPromiseRejectionWarning|Use `node --trace-warnings/.test(line))
    .join('\n');

/** Whether every line of `few` is in `many`, in that order. */
function within(few, many) {
  let at = 0;
  for (const line of many) if (at < few.length && line === few[at]) at += 1;
  return at === few.length;
}

const jobs = [];
for (const mode of modes)
  for (const [trigger, how] of Object.entries(triggers))
    for (const [reason, value] of Object.entries(reasons))
      for (const [listener, code] of Object.entries(listeners))
        for (const place of places) {
          if (place === 'after' && listener === 'none') continue;
          jobs.push({ mode, trigger, how, reason, value, listener, code, place });
        }

const counts = { same: 0, sightingsOrWarnings: 0, ranOn: 0, otherwise: 0 };
const shown = {};

async function one({ mode, trigger, how, reason, value, listener, code, place }) {
  const body = last.has(trigger) ? `${tail}\n${how(value)}\n` : `${how(value)}\n${tail}\n`;
  const setUp = `import { init } from ${JSON.stringify(core)};\ninit('k', '1', 't', '${url}');\n`;
  const withIt = place === 'before' ? `${code}\n${setUp}${body}` : `${setUp}${code}\n${body}`;
  const withoutIt = `${code}\n${body}`;
  const flags = mode ? [mode] : [];
  const [plain, sdk] = await Promise.all([run(withoutIt, flags), run(withIt, flags)]);

  const sameEnd = plain.code === sdk.code && plain.signal === sdk.signal;
  const plainErr = steady(plain.err);
  const sdkErr = steady(sdk.err);
  if (sameEnd && plain.out === sdk.out && plainErr === sdkErr) {
    counts.same += 1;
    return;
  }

  const outKnown = withoutSecondSighting(plain.out) === withoutSecondSighting(sdk.out);
  const errKnown =
    plainErr === sdkErr ||
    (mode.endsWith('strict') && withoutWarnings(plainErr) === withoutWarnings(sdkErr));
  if (sameEnd && outKnown && errKnown) {
    counts.sightingsOrWarnings += 1;
    return;
  }

  // Named in the README: the program runs on while the report of its crash
  // leaves. What it prints in that time is extra. Nothing that was printed
  // without the package is missing, and it ends the same way.
  const lines = (output) => output.split('\n').filter(Boolean);
  const notTheHint = (line) => !/^\(Use `node --trace-uncaught/.test(line);
  const crashed = plain.code === 1 && !plain.out.includes('alive at 250');
  if (
    sameEnd &&
    crashed &&
    within(lines(withoutSecondSighting(plain.out)), lines(withoutSecondSighting(sdk.out))) &&
    within(lines(plainErr).filter(notTheHint), lines(sdkErr).filter(notTheHint))
  ) {
    counts.ranOn += 1;
    return;
  }

  counts.otherwise += 1;
  const kind = `${mode || 'default'} ${trigger} ${listener}`;
  shown[kind] = (shown[kind] ?? 0) + 1;
  if (shown[kind] > 2 && !process.argv.includes('--all')) return;
  console.log(
    `--- [${mode || 'default'}] ${trigger} ${reason}, listeners: ${listener} (${place} init)\n` +
      (sameEnd ? '' : ` ended ${plain.code}/${plain.signal} without, ${sdk.code}/${sdk.signal} with\n`) +
      (outKnown ? '' : ` stdout without: ${JSON.stringify(plain.out)}\n stdout with:    ${JSON.stringify(sdk.out)}\n`) +
      (errKnown ? '' : ` stderr without: ${JSON.stringify(plainErr.slice(0, 600))}\n stderr with:    ${JSON.stringify(sdkErr.slice(0, 600))}\n`),
  );
}

let next = 0;
await Promise.all(
  Array.from({ length: 8 }, async () => {
    while (next < jobs.length) await one(jobs[next++]);
  }),
);

console.log(
  `${jobs.length} programs, each run with the package and without it:\n` +
    `  ${counts.same} the same to the letter\n` +
    `  ${counts.sightingsOrWarnings} differ only in a monitor listener seeing a held crash twice, or in Node's strict-mode warning\n` +
    `  ${counts.ranOn} differ only in what the program printed while the report of its crash left\n` +
    `  ${counts.otherwise} differ otherwise`,
);
sink.close();
rmSync(dir, { recursive: true, force: true });
process.exit(counts.otherwise === 0 ? 0 : 1);
