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
// Not part of `yarn test`: it starts about fifteen thousand processes and takes
// a few minutes. Run it after a change to lib/node/init.ts, on Node and on Bun:
//
//   corepack yarn workspace @catch.dev/core build
//   corepack yarn workspace @catch.dev/core-node-test sweep
//   corepack yarn workspace @catch.dev/core-node-test sweep:bun
//
// It ends with exit code 1 if a case differs in a way the README does not name.
//
// To look at some cases only, or at another build (one with a fault put in, to
// see that the sweep finds it): SWEEP_ONLY is a regular expression over
// "<mode, or default> <trigger> <reason> <listener> <place>", and SWEEP_CORE
// the path of a build's dist/node/index.js.
//
//   SWEEP_ONLY='^default (throw|rejectTwice) error none' bun sweep.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Run by Bun (`bun sweep.mjs`), every program runs on Bun, and what Bun does
// differently with the package is what the README's Bun sections name.
const onBun = typeof process.versions.bun === 'string';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = pathToFileURL(
  process.env.SWEEP_CORE ?? path.resolve(here, '../core/dist/node/index.js'),
).href;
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
      env: { ...process.env, NODE_OPTIONS: '', BUN_OPTIONS: '' },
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
  // A rejection made in the program's last callback, once the timers of the
  // tail below have run: nothing is left to keep the program going. Bun deals
  // with it only once it has said that the event loop is out of work.
  rejectAtTheEnd: (r) => `setTimeout(() => { Promise.reject(${r}); }, 320);`,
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
  // An async listener for the end of the event loop: Bun, left to itself,
  // runs its code after the await only in a program that has used
  // process.nextTick, which none of these does.
  beforeExit: `process.on('beforeExit', async () => { console.log('B'); await null; console.log('B after'); });`,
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
  if (onBun) return steadyOnBun(err);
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

/**
 * The same on Bun: without the lines of source it shows above an error and the
 * caret under them, and its version. Named in the README: the columns, how an
 * anonymous function's frame is written, and the frames of Bun's own code.
 */
function steadyOnBun(err) {
  return err
    .replace(/c-[a-z0-9]+\.mjs:\d+(:\d+)?/g, 'c.mjs')
    .replace(/^(\s*)at <anonymous> \((.*)\)$/gm, '$1at $2')
    .split('\n')
    .filter(
      (line) =>
        line.trim() !== '' &&
        !/^\s*\d+ \| /.test(line) &&
        !/^\s*\^\s*$/.test(line) &&
        !/^Bun v\d/.test(line) &&
        !/^\s*at .*\(native:[\d:]+\)$/.test(line),
    )
    .join('\n');
}

// Named in the README: a listener for the monitor event sees a crash that was
// held back twice.
const withoutSecondSighting = (out) =>
  out
    .split('\n')
    .filter((line, at, all) => !(/^M /.test(line) && all[at - 1] === line))
    .join('\n');

// Named in the README: in "strict" mode Node goes on to print its warning
// about a rejection whose crash was held back (with the error's frames, where
// it is an error).
const withoutWarnings = (err) => {
  const kept = [];
  let inWarning = false;
  for (const line of err.split('\n')) {
    if (/UnhandledPromiseRejectionWarning|Use `node --trace-warnings/.test(line)) inWarning = true;
    else if (!(inWarning && /^\s+at /.test(line))) {
      inWarning = false;
      kept.push(line);
    }
  }
  return kept.join('\n');
};

/** Whether every line of `few` is in `many`, in that order. */
function within(few, many) {
  let at = 0;
  for (const line of many) if (at < few.length && line === few[at]) at += 1;
  return at === few.length;
}

// On Bun, what the README names for Bun. Each takes from both runs' output what
// one difference changes, so that whatever is left must be the same.

/** Bun's stderr as blocks: a line that is not a frame, with the frames under it. */
function blocks(err) {
  const all = [];
  for (const line of err.split('\n')) {
    if (/^\s+at /.test(line) && all.length > 0) all[all.length - 1].push(line);
    else all.push([line]);
  }
  return all.map((block) => block.join('\n'));
}
const isWarning = (block) => /^UnhandledPromiseRejectionWarning/.test(block);
// Bun's warning about a rejection that was handled after it was said to be
// unhandled: printed where the program, running on, handles one late.
const isHandledLate = (block) => /^PromiseRejectionHandledWarning: /.test(block);

// A thrown value that is not an error is printed again under "error", where Bun
// showed the line it was thrown from.
const shownValues = { string: ['a string'], object: ['{', '  a: 1,', '}'], nothing: ['undefined'] };

/**
 * Whether a monitor listener was told of every crash it was told of without the
 * package, in that order, and of each at most twice, the second time maybe as
 * an exception. Each sighting is a line "M <origin>". `unseenRejection`: also
 * of a rejection that Bun, without the package, told it nothing of.
 */
function sightingsKnown(plainOut, sdkOut, unseenRejection = false) {
  const sighting = (line) => /^M /.test(line);
  const plainSeen = plainOut.split('\n').filter(sighting);
  const sdkSeen = sdkOut.split('\n').filter(sighting);
  const most = 2 * (plainSeen.length + (unseenRejection ? 1 : 0));
  if (!within(plainSeen, sdkSeen) || sdkSeen.length > most) return false;
  return sdkSeen.every(
    (line) =>
      line === 'M uncaughtException' ||
      plainSeen.includes(line) ||
      (unseenRejection && line === 'M unhandledRejection'),
  );
}

/** What a run printed to stdout, without what a monitor listener was told. */
const withoutSightings = (out) => out.split('\n').filter((line) => !/^M /.test(line));

/** Whether every one of `few` is in `many`, in any order. */
function among(few, many) {
  const left = [...many];
  return few.every((one) => {
    const at = left.indexOf(one);
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}

/** Why a run on Bun differs from the run without the package, if the README says. */
function namedOnBun({ mode, reason, trigger, listener, code }, plain, sdk, plainErr, sdkErr) {
  const errOf = (err) => {
    // The error Bun raises for a rejection of a value that is not an error,
    // thrown again with the other crashes of its turn, is printed under Bun's
    // "error" line, as any thrown value that is not an error is. (One of the
    // program's own carries the frames of where it was thrown.)
    let all = blocks(err).filter(
      (block, at, every) =>
        !(block === 'error' && /^UnhandledPromiseRejection: /.test(every[at + 1] ?? '')),
    );
    if (reason !== 'error') {
      const value = new Set(shownValues[reason] ?? []);
      all = all
        .map((block) => block.split('\n').filter((line) => !value.has(line) && !/^\s+at /.test(line)).join('\n'))
        .filter(Boolean);
    }
    // With "throw", Bun prints the error it raises from a rejection, then what
    // the promise was rejected with: an error twice, any other value once
    // wrapped (ERR_UNHANDLED_REJECTION) and once as it is. With the package,
    // the first. (Where the package leaves a rejection to Bun, as Bun prints it.)
    if (mode.endsWith('=throw')) {
      all = all.filter(
        (block, at) => !(/^ code: "ERR_UNHANDLED_REJECTION"$/.test(all[at - 1] ?? '') && /^error(: |$)/.test(block)),
      );
    }
    // An error a listener throws again is shown with the frames of where it was made.
    if (listener === 'rejectionRethrows') all = all.map((block) => block.split('\n')[0]);
    return all;
  };
  const plainBlocks = errOf(plainErr);
  const sdkBlocks = errOf(sdkErr);
  // The same blocks in the same order. With "throw", a run of the same block
  // (Bun's own two of one rejection, or two rejections that print alike) is
  // as long with the package, where it left the rejections to Bun, or half as
  // long, where it printed them: never anything else.
  const sameBlocks = (plainAll, sdkAll) => {
    if (!mode.endsWith('=throw')) return plainAll.join('\n') === sdkAll.join('\n');
    const runs = (all) =>
      all.reduce((found, block) => {
        const previous = found[found.length - 1];
        if (previous?.block === block) previous.times += 1;
        else found.push({ block, times: 1 });
        return found;
      }, []);
    const plainRuns = runs(plainAll);
    const sdkRuns = runs(sdkAll);
    return (
      plainRuns.length === sdkRuns.length &&
      plainRuns.every(
        ({ block, times }, at) =>
          sdkRuns[at].block === block &&
          (sdkRuns[at].times === times || sdkRuns[at].times * 2 === times),
      )
    );
  };
  // The warning about a rejection of a crash's turn comes before the crash's
  // error; with "strict", it is printed also where Bun ends the process first.
  const others = (all) => all.filter((block) => !isWarning(block));
  const warnings = (all) => all.filter(isWarning);
  // In a program that has never used \`process\`, Bun prints a rejection made
  // in its last callback as it prints one made earlier: with "strict", its
  // warnings follow the error. The package uses \`process\`, and Bun then
  // prints the error alone, as in any program that uses it.
  const neverUsedProcess = trigger === 'rejectAtTheEnd' && listener === 'none';
  const knownWarnings = mode.endsWith('=strict')
    ? neverUsedProcess || among(warnings(plainBlocks), warnings(sdkBlocks))
    : among(warnings(plainBlocks), warnings(sdkBlocks)) &&
      warnings(plainBlocks).length === warnings(sdkBlocks).length;
  const sameEnd = plain.code === sdk.code && plain.signal === sdk.signal;
  // With "throw" and "strict", a rejection made in the turn of an exception:
  // Bun ends the process over the two and tells no listener of the rejection.
  // With the package, which holds the exception, they are told of it.
  const sameTurnRejection = /=(throw|strict)$/.test(mode) && trigger === 'rejectThenThrow';
  const sightings = sightingsKnown(plain.out, sdk.out, sameTurnRejection);
  // With "strict", a rejection that the program handles 5 ms later, where Bun
  // ends the process over it: whether that timer runs first, and its line is
  // printed, is a race in Bun itself. Bun 1.3, left to itself, printed it in 8
  // of 20 runs of the same program.
  const lateCatchRace =
    mode.endsWith('=strict') &&
    trigger === 'rejectLaterHandled' &&
    plain.code === 1 &&
    !plain.out.includes('alive at 250');
  const notRaced = (line) => !(lateCatchRace && line === 'caught late');
  const plainOut = withoutSightings(plain.out).filter(notRaced);
  // Where Bun, left to itself, deals with a rejection made in the program's
  // last callback, the package tells a listener for 'exit' 1 where Bun tells
  // it 0, and an async listener for 'beforeExit' gets past its await.
  const atTheEnd = trigger === 'rejectAtTheEnd' && mode === '';
  const sdkOut = withoutSightings(sdk.out)
    .map((line) => (atTheEnd && line === 'exit event 1' ? 'exit event 0' : line))
    .filter((line) => !(atTheEnd && line === 'B after'))
    .filter(notRaced);
  if (
    sameEnd &&
    sightings &&
    plainOut.join('\n') === sdkOut.join('\n') &&
    sameBlocks(others(plainBlocks), others(sdkBlocks)) &&
    knownWarnings
  ) {
    return 'named';
  }
  // The program runs on while the report of its crash leaves. What it prints
  // in that time is extra (and what Bun prints for it: its warning about a
  // rejection handled late). Nothing that was printed without the package is
  // missing, and it ends the same way. A crash's own error is not extra: each
  // is printed as many times as without the package, and a crash in that
  // time is reported, not printed.
  const crashed = plain.code === 1 && !plain.out.includes('alive at 250');
  const printedWithout = new Set(others(plainBlocks));
  const printedAgain = others(sdkBlocks).filter((block) => printedWithout.has(block));
  if (
    sameEnd &&
    crashed &&
    sightings &&
    within(plainOut.filter(Boolean), sdkOut.filter(Boolean)) &&
    printedAgain.length === others(sdkBlocks).filter((block) => !isHandledLate(block)).length &&
    sameBlocks(others(plainBlocks), printedAgain) &&
    among(warnings(plainBlocks), warnings(sdkBlocks))
  ) {
    return 'ranOn';
  }
  // With "strict", a rejection made in the turn of an exception: the app's
  // listener for rejections is told of it, as Bun does not tell it without the
  // package, and one that ends the process ends it with its own code.
  if (
    mode.endsWith('=strict') &&
    trigger === 'rejectThenThrow' &&
    code.includes("'unhandledRejection'") &&
    (sameEnd || sdk.code === 7) &&
    sightings &&
    within(plainOut.filter(Boolean), sdkOut.filter(Boolean)) &&
    within(others(plainBlocks), sdkBlocks)
  ) {
    return 'named';
  }
  return null;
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
if (process.env.SWEEP_ONLY) {
  const only = new RegExp(process.env.SWEEP_ONLY);
  const kept = jobs.filter(({ mode, trigger, reason, listener, place }) =>
    only.test(`${mode || 'default'} ${trigger} ${reason} ${listener} ${place}`),
  );
  jobs.splice(0, jobs.length, ...kept);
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

  const onBunBecause = onBun
    ? namedOnBun({ mode, reason, trigger, listener, code }, plain, sdk, plainErr, sdkErr)
    : null;
  if (onBunBecause === 'named') {
    counts.sightingsOrWarnings += 1;
    return;
  }
  if (onBunBecause === 'ranOn') {
    counts.ranOn += 1;
    return;
  }

  if (onBun) {
    differs(sameEnd, plain, sdk, plainErr, sdkErr, { mode, trigger, reason, listener, place });
    return;
  }

  // With "strict", a listener for 'warning' is told of that warning too.
  const withoutWarningEvents = (out) =>
    withoutSecondSighting(out)
      .split('\n')
      .filter((line) => !(mode.endsWith('strict') && line === 'W UnhandledPromiseRejectionWarning'))
      .join('\n');
  const outKnown = withoutWarningEvents(plain.out) === withoutWarningEvents(sdk.out);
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

  differs(sameEnd, plain, sdk, plainErr, sdkErr, { mode, trigger, reason, listener, place }, outKnown, errKnown);
}

/** Count a case that differs in a way the README does not name, and show it. */
function differs(sameEnd, plain, sdk, plainErr, sdkErr, { mode, trigger, reason, listener, place }, outKnown = false, errKnown = false) {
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
  `${jobs.length} programs, each run on ${onBun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`} with the package and without it:\n` +
    `  ${counts.same} the same to the letter\n` +
    (onBun
      ? `  ${counts.sightingsOrWarnings} differ only as the README says Bun does\n`
      : `  ${counts.sightingsOrWarnings} differ only in a monitor listener seeing a held crash twice, or in Node's strict-mode warning\n`) +
    `  ${counts.ranOn} differ only in what the program printed while the report of its crash left\n` +
    `  ${counts.otherwise} differ otherwise`,
);
sink.close();
rmSync(dir, { recursive: true, force: true });
process.exit(counts.otherwise === 0 ? 0 : 1);
