// Tests for scripts/release.mjs, the Release workflow's decisions. CI runs
// them after the build: node --test scripts/release.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  compareVersions,
  decide,
  dependencyProblems,
  describe as describePlanned,
  failuresOf,
  gate,
  integrityOf,
  manifestProblems,
  plan,
  publish,
  releaseOrder,
  sourceMapProblems,
  tarballProblems,
  textProblems,
  untar,
  yarnPack,
} from './release.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

function scratch(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes files into a folder; objects become JSON. */
function write(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(
      path.join(dir, name),
      typeof content === 'string' ? content : JSON.stringify(content, null, 2),
    );
  }
  return dir;
}

const manifest = (name, version, more = {}) => ({
  name,
  version,
  author: 'catch.dev',
  license: 'Apache-2.0',
  main: './dist/index.js',
  homepage: 'https://github.com/catchdotdev/js#readme',
  repository: { type: 'git', url: 'git+https://github.com/catchdotdev/js.git' },
  bugs: { url: 'https://github.com/catchdotdev/js/issues' },
  ...more,
});

/** An unpacked tarball that passes every check. */
const goodTarball = (more = {}) => ({
  'package.json': manifest('@catch.dev/core', '1.0.5'),
  LICENSE: 'Apache License 2.0',
  'README.md': '# @catch.dev/core\n\nWrite to support@catch.dev, or see https://catch.dev/docs.\n',
  'dist/index.js': 'export const x = 1;\n//# sourceMappingURL=index.js.map\n',
  'dist/index.js.map': { version: 3, sources: ['../lib/index.ts'], sourcesContent: ['export const x = 1;'] },
  ...more,
});
const expected = { name: '@catch.dev/core', version: '1.0.5', repository: 'catchdotdev/js' };

const decision = (more) =>
  decide({
    name: '@catch.dev/core',
    version: '1.0.5',
    versions: [],
    latest: null,
    integrity: 'sha512-this',
    npmIntegrity: null,
    tagCommit: null,
    sha: SHA,
    ...more,
  });

// Versions and decisions -------------------------------------------------------

test('compareVersions follows semver precedence, prereleases included', () => {
  const ordered = [
    '0.0.5',
    '0.1.0',
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
    '1.0.5',
    '1.0.12',
    '1.2.0',
    '10.0.0',
  ];
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.ok(compareVersions(ordered[i], ordered[i + 1]) < 0, `${ordered[i]} < ${ordered[i + 1]}`);
    assert.ok(compareVersions(ordered[i + 1], ordered[i]) > 0, `${ordered[i + 1]} > ${ordered[i]}`);
  }
  assert.equal(compareVersions('1.0.5', '1.0.5'), 0);
  assert.equal(compareVersions('1.0.5+build.1', '1.0.5'), 0);
  assert.throws(() => compareVersions('1.0', '1.0.0'), /not a version/);
});

test('a version npm does not have is published, under latest', () => {
  assert.deepEqual(decision({ versions: [] }), {
    action: 'publish',
    distTag: 'latest',
    reason: 'not on npm yet',
  });
  assert.deepEqual(decision({ versions: ['1.0.4'], latest: '1.0.4' }), {
    action: 'publish',
    distTag: 'latest',
    reason: 'npm has up to 1.0.4',
  });
});

test('a version npm has is skipped', () => {
  const result = decision({ versions: ['1.0.4', '1.0.5'], latest: '1.0.5', tagCommit: SHA });
  assert.equal(result.action, 'skip');
  assert.equal(result.warning, undefined);
});

test('a version lower than the newest on npm stops the release', () => {
  const result = decision({ version: '1.0.4', versions: ['1.0.5'], latest: '1.0.5' });
  assert.equal(result.action, 'fail');
  assert.match(result.reason, /1\.0\.4 is lower than 1\.0\.5, the newest on npm/);
  // The newest counts whatever its dist-tag: here latest was moved back.
  assert.equal(decision({ version: '1.0.6', versions: ['1.0.5', '2.0.0'], latest: '1.0.5' }).action, 'fail');
});

test('latest never moves down, and a prerelease goes out under next', () => {
  assert.equal(decision({ version: '1.0.5', versions: ['1.0.6'], latest: '1.0.6' }).action, 'fail');
  // Even with a registry whose latest is above every version it lists.
  assert.match(
    decision({ version: '1.0.5', versions: ['1.0.4'], latest: '1.0.6' }).reason,
    /would move latest down from 1\.0\.6/,
  );
  assert.deepEqual(decision({ version: '1.1.0-beta.0', versions: ['1.0.5'], latest: '1.0.5' }), {
    action: 'publish',
    distTag: 'next',
    reason: 'npm has up to 1.0.5',
  });
  // A release above a published prerelease goes out as latest.
  assert.equal(
    decision({ version: '1.1.0', versions: ['1.0.5', '1.1.0-beta.0'], latest: '1.0.5' }).distTag,
    'latest',
  );
});

test("a version on npm without its tag is tagged, only when npm serves this commit's tarball", () => {
  const same = decision({ versions: ['1.0.5'], latest: '1.0.5', npmIntegrity: 'sha512-this' });
  assert.equal(same.action, 'tag');
  const other = decision({ versions: ['1.0.5'], latest: '1.0.5', npmIntegrity: 'sha512-other' });
  assert.equal(other.action, 'skip');
  assert.match(other.warning, /Tag the commit it was published from by hand/);
});

test("a tag that marks another commit stops the release of a version npm doesn't have", () => {
  const result = decision({ versions: ['1.0.4'], tagCommit: OTHER });
  assert.equal(result.action, 'fail');
  assert.match(result.reason, /already marks bbbbbbb/);
  // The same commit, tagged by hand before the release: published, the tag kept.
  assert.equal(decision({ versions: ['1.0.4'], tagCommit: SHA }).action, 'publish');
});

// Order and dependencies -------------------------------------------------------

const pkg = (name, version, deps = {}, field = 'dependencies') => ({
  dir: `packages/${name}`,
  manifest: { name, version, [field]: deps },
});

test('dependencies come first: core, then react, then next', () => {
  const next = pkg('@catch.dev/next', '1.0.8', {
    '@catch.dev/core': '^1.0.5',
    '@catch.dev/react': '^0.0.5',
    react: '^18',
  });
  const react = pkg('@catch.dev/react', '0.0.5', { '@catch.dev/core': '^1.0.5' });
  const core = pkg('@catch.dev/core', '1.0.5');
  // A devDependency counts too: the bundle of browser-script is built from core.
  const script = pkg(
    '@catch.dev/browser-script',
    '1.0.20',
    { '@catch.dev/core': 'workspace:*' },
    'devDependencies',
  );
  const feedback = pkg('@catch.dev/feedback', '0.1.0');
  for (const input of [
    [next, react, core, script, feedback],
    [feedback, script, core, react, next],
    [react, next, feedback, core, script],
  ]) {
    assert.deepEqual(
      releaseOrder(input).map((p) => p.manifest.name),
      [
        '@catch.dev/core',
        '@catch.dev/browser-script',
        '@catch.dev/feedback',
        '@catch.dev/react',
        '@catch.dev/next',
      ],
    );
  }
});

test('packages that depend on each other in a circle stop the release', () => {
  const a = pkg('@catch.dev/a', '1.0.0', { '@catch.dev/b': '^1.0.0' });
  const b = pkg('@catch.dev/b', '1.0.0', { '@catch.dev/a': '^1.0.0' });
  assert.throws(
    () => releaseOrder([a, b, pkg('@catch.dev/c', '1.0.0')]),
    /in a circle: @catch\.dev\/a, @catch\.dev\/b/,
  );
});

test('a package asks for the others at their version in this commit', () => {
  const workspaces = [
    pkg('@catch.dev/core', '1.0.6'),
    { dir: 'packages/t', manifest: { name: '@catch.dev/t', version: '1.0.0', private: true } },
  ];
  assert.deepEqual(
    dependencyProblems({ dependencies: { '@catch.dev/core': '^1.0.6', react: '^18' } }, workspaces),
    [],
  );
  assert.deepEqual(dependencyProblems({ dependencies: { '@catch.dev/core': '1.0.6' } }, workspaces), []);
  // ^1.0.5 would let an app pair it with core 1.0.5, which it was never tested with.
  assert.match(
    dependencyProblems({ dependencies: { '@catch.dev/core': '^1.0.5' } }, workspaces)[0],
    /ask for "\^1\.0\.6"/,
  );
  assert.match(
    dependencyProblems({ peerDependencies: { '@catch.dev/core': '>=1.0.0' } }, workspaces)[0],
    /peerDependencies asks for/,
  );
  assert.match(
    dependencyProblems({ dependencies: { '@catch.dev/t': '1.0.0' } }, workspaces)[0],
    /private and never published/,
  );
  // Development dependencies don't reach apps.
  assert.deepEqual(dependencyProblems({ devDependencies: { '@catch.dev/core': '1.0.0' } }, workspaces), []);
});

// Tarballs -------------------------------------------------------------------

test('a good tarball passes', (t) => {
  assert.deepEqual(tarballProblems(write(scratch(t), goodTarball()), expected), []);
});

test('a workspace: range left in a packed package.json stops the release', (t) => {
  const packed = manifest('@catch.dev/browser-script', '1.0.20', {
    devDependencies: { '@catch.dev/core': 'workspace:*' },
  });
  assert.deepEqual(
    manifestProblems(packed, { ...expected, name: '@catch.dev/browser-script', version: '1.0.20' }),
    [
      'package.json: devDependencies has @catch.dev/core "workspace:*", which only resolves inside this repository',
    ],
  );
  const dir = write(
    scratch(t),
    goodTarball({
      'package.json': manifest('@catch.dev/core', '1.0.5', {
        dependencies: { '@catch.dev/x': 'workspace:^' },
      }),
    }),
  );
  assert.match(tarballProblems(dir, expected).join('\n'), /dependencies has @catch\.dev\/x "workspace:\^"/);
});

test('a tarball must hold LICENSE, README and dist, every entry point, and nothing else', (t) => {
  const dir = write(
    scratch(t),
    goodTarball({
      'package.json': manifest('@catch.dev/core', '1.0.5', {
        types: './dist/index.d.ts',
        exports: { '.': { import: './dist/index.js', require: './dist/cjs/index.js' } },
      }),
      '.env': 'KEY=1',
      'lib/index.ts': '',
    }),
  );
  rmSync(path.join(dir, 'LICENSE'));
  const problems = tarballProblems(dir, expected);
  assert.ok(problems.includes('LICENSE is missing'), problems.join('\n'));
  assert.ok(problems.includes('dist/index.d.ts is named in package.json and missing'), problems.join('\n'));
  assert.ok(problems.includes('dist/cjs/index.js is named in package.json and missing'), problems.join('\n'));
  assert.ok(
    problems.some((p) => /not \.env, lib\/index\.ts$/.test(p)),
    problems.join('\n'),
  );

  const empty = write(scratch(t), {
    'package.json': manifest('@catch.dev/core', '1.0.5'),
    LICENSE: 'x',
    'README.md': 'x',
  });
  assert.ok(tarballProblems(empty, expected).includes('dist/ is missing'));
});

test('source maps name their sources by relative paths only', (t) => {
  assert.deepEqual(sourceMapProblems('a.js.map', { sources: ['../lib/a.ts', '../../lib/b.ts'] }), []);
  for (const map of [
    { sources: ['/home/runner/work/js/js/packages/core/lib/a.ts'] },
    { sources: ['file:///opt/build/lib/a.ts'] },
    { sources: ['C:\\build\\lib\\a.ts'] },
    { sourceRoot: '/opt/build/', sources: ['lib/a.ts'] },
  ]) {
    assert.equal(sourceMapProblems('a.js.map', map).length, 1, JSON.stringify(map));
  }
  // A map inside the JavaScript is read too.
  const inline = Buffer.from(JSON.stringify({ version: 3, sources: ['/opt/build/lib/a.ts'] })).toString(
    'base64',
  );
  const dir = write(
    scratch(t),
    goodTarball({
      'dist/index.js': `x;\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,${inline}\n`,
    }),
  );
  assert.deepEqual(tarballProblems(dir, expected), ['dist/index.js: it names a source by an absolute path']);
});

test("no email address but catch.dev's, and no home folder, in any file; the messages don't repeat them", (t) => {
  const allowed =
    'support@catch.dev me@catch.dev a@mail.catch.dev you@example.com placeholder: "you@email.com" @catch.dev/core@1.0.5 react@18.3.1';
  assert.deepEqual(textProblems('README.md', allowed), []);
  const text =
    'line one\nAsk jane@mail.test\nbuilt in /Users/jane/src and /home/runner/work\nor C:\\Users\\jane\\src and file:///home/jane/x\n';
  const problems = textProblems('dist/index.js', text);
  assert.deepEqual(problems, [
    "dist/index.js:2: an email address that is not catch.dev's",
    "dist/index.js:3: a path inside someone's home folder",
    "dist/index.js:3: a path inside someone's home folder",
    "dist/index.js:4: a path inside someone's home folder",
    "dist/index.js:4: a path inside someone's home folder",
  ]);
  assert.doesNotMatch(problems.join('\n'), /jane|mail\.test|runner/);
  // URLs that happen to contain /home/ are not folders.
  assert.deepEqual(
    textProblems('README.md', 'See https://example.com/home/page and https://catch.dev/Users/x.'),
    [],
  );
  // Found in a tarball's source map, too.
  const dir = write(
    scratch(t),
    goodTarball({
      'dist/index.js.map': {
        version: 3,
        sources: ['../lib/a.ts'],
        sourcesContent: ['// by someone@mail.test'],
      },
    }),
  );
  const found = tarballProblems(dir, expected);
  assert.equal(found.length, 1, found.join('\n'));
  assert.match(found[0], /^dist\/index\.js\.map:\d+: an email address that is not catch\.dev's$/);
});

test('package.json names catch.dev, and this repository for the provenance', () => {
  const problems = (more) => manifestProblems(manifest('@catch.dev/core', '1.0.5', more), expected);
  assert.deepEqual(problems({}), []);
  assert.deepEqual(problems({ author: 'catch.dev <support@catch.dev> (https://catch.dev)' }), []);
  assert.deepEqual(problems({ author: 'Jane Doe' }), ['package.json: the author is not catch.dev']);
  assert.deepEqual(problems({ author: { name: 'Jane Doe', email: 'jane@example.com' } }), [
    'package.json: the author is not catch.dev',
  ]);
  assert.deepEqual(problems({ contributors: ['Jane Doe'] }), [
    'package.json: contributors names someone other than catch.dev',
  ]);
  assert.match(
    problems({ repository: { url: 'git+https://github.com/someone/js.git' } })[0],
    /repository is not https:\/\/github\.com\/catchdotdev\/js/,
  );
  assert.match(problems({ homepage: 'https://someone.example.com' })[0], /homepage points outside/);
  assert.match(
    problems({ version: '1.0.6' })[0],
    /is for @catch\.dev\/core@1\.0\.6, not @catch\.dev\/core@1\.0\.5/,
  );
});

// Whether to publish -----------------------------------------------------------

const ready = {
  todo: 7,
  dryRun: false,
  onMain: true,
  sha: SHA,
  mainHead: SHA,
  tokenSet: true,
  repoPrivate: false,
};

test('publishing waits, without failing, for the token, a public repository and the newest main', () => {
  assert.deepEqual(gate(ready), { publish: true, refusals: [], waits: [] });
  assert.deepEqual(gate({ ...ready, tokenSet: false }), {
    publish: false,
    refusals: [],
    waits: ['the NPM_TOKEN secret is not set'],
  });
  assert.match(
    gate({ ...ready, repoPrivate: true }).waits[0],
    /npm takes provenance only from public repositories/,
  );
  assert.match(gate({ ...ready, mainHead: OTHER }).waits[0], /main has moved on to bbbbbbb/);
  assert.deepEqual(gate({ ...ready, todo: 0 }), { publish: false, refusals: [], waits: [] });
});

test("a real run refuses a commit that isn't on main; a dry run says so and goes on", () => {
  assert.deepEqual(gate({ ...ready, onMain: false }), {
    publish: false,
    refusals: ['aaaaaaa is not on main'],
    waits: [],
  });
  const dry = gate({ ...ready, dryRun: true, onMain: false });
  assert.deepEqual(dry.refusals, []);
  assert.deepEqual(dry.waits, [
    'this is a dry run',
    'aaaaaaa is not on main, and a real run would refuse it',
  ]);
  assert.equal(dry.publish, false);
});

// Planning, with a stand-in for yarn pack and the registry ----------------------

/** A repository of packages, and a pack that copies a package as it is, rewriting nothing. */
function fakeRepository(t, packages) {
  const dir = scratch(t);
  write(dir, { 'package.json': { name: 'root', private: true, workspaces: ['packages/*'] } });
  for (const [folder, files] of Object.entries(packages)) write(path.join(dir, 'packages', folder), files);
  return {
    root: dir,
    pack: (packageDir, file) => writeFileSync(file, packageDir),
    unpack: (file, into) =>
      cpSync(readFileSync(file, 'utf8'), path.join(into, 'package'), { recursive: true }),
  };
}
const noTags = { tagCommit: () => null };
const nothingOnNpm = { view: () => null, served: () => null };

test('the plan publishes what npm lacks in dependency order, and stops on a workspace: range a pack left', (t) => {
  const repo = fakeRepository(t, {
    react: goodTarball({
      'package.json': manifest('@catch.dev/react', '0.0.5', {
        dependencies: { '@catch.dev/core': '^1.0.5' },
      }),
    }),
    core: goodTarball(),
    'core-test': {
      'package.json': {
        name: '@catch.dev/core-test',
        version: '1.0.0',
        private: true,
        dependencies: { '@catch.dev/core': 'workspace:*' },
      },
    },
  });
  const out = path.join(scratch(t), 'out');
  const result = plan({
    ...repo,
    out,
    sha: SHA,
    repository: 'catchdotdev/js',
    npm: nothingOnNpm,
    git: noTags,
  });
  assert.deepEqual(result.packages.map(describePlanned), [
    'would publish @catch.dev/core@1.0.5 as "latest" (not on npm yet), then tag @catch.dev/core@1.0.5',
    'would publish @catch.dev/react@0.0.5 as "latest" (not on npm yet), then tag @catch.dev/react@0.0.5',
  ]);
  assert.deepEqual(failuresOf(result), []);
  assert.ok(existsSync(path.join(out, 'catch.dev-core-1.0.5.tgz')));

  // Had the pack left the range as it is in the repository:
  const left = fakeRepository(t, {
    core: goodTarball(),
    react: goodTarball({
      'package.json': manifest('@catch.dev/react', '0.0.5', {
        dependencies: { '@catch.dev/core': 'workspace:^' },
      }),
    }),
  });
  const stopped = plan({
    ...left,
    out: path.join(scratch(t), 'out'),
    sha: SHA,
    repository: 'catchdotdev/js',
    npm: nothingOnNpm,
    git: noTags,
  });
  assert.deepEqual(
    failuresOf(stopped).map((p) => p.tag),
    ['@catch.dev/react@0.0.5'],
  );
  assert.match(
    failuresOf(stopped)[0].problems.join('\n'),
    /"workspace:\^", which only resolves inside this repository/,
  );
});

test("the plan doesn't stop on a package it isn't publishing, and says what is wrong with it", (t) => {
  const repo = fakeRepository(t, { core: goodTarball({ 'notes.txt': 'x' }) });
  const npm = {
    view: () => ({ versions: ['1.0.5'], latest: '1.0.5' }),
    served: () => ({ version: '1.0.5', integrity: 'sha512-other' }),
  };
  const result = plan({
    ...repo,
    out: path.join(scratch(t), 'out'),
    sha: SHA,
    repository: 'catchdotdev/js',
    npm,
    git: { tagCommit: () => SHA },
  });
  assert.equal(result.packages[0].action, 'skip');
  assert.equal(result.packages[0].problems.length, 1);
  assert.deepEqual(failuresOf(result), []);
});

// Publishing, with stand-ins for npm and git -----------------------------------

/** A release folder as the plan leaves it, for the packages given as [name, version, action]. */
function releaseFolder(t, packages) {
  const dir = scratch(t);
  const entries = packages.map(([name, version, action = 'publish']) => {
    const tarball = `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`;
    writeFileSync(path.join(dir, tarball), `${name} ${version}`);
    return {
      name,
      version,
      tag: `${name}@${version}`,
      tarball,
      integrity: integrityOf(path.join(dir, tarball)),
      action,
      distTag: 'latest',
    };
  });
  write(dir, { 'plan.json': { sha: SHA, packages: entries } });
  return { dir, entries };
}

/** A registry that serves what is published to it, as these tarballs. */
function fakeNpm(dir, entries, { has = {}, failPublishing = null, serves = true } = {}) {
  const registry = structuredClone(has); // name → { version: integrity }
  const calls = [];
  return {
    calls,
    registry,
    whoami: () => calls.push('whoami'),
    view: (name) =>
      registry[name]
        ? { versions: Object.keys(registry[name]), latest: Object.keys(registry[name]).at(-1) }
        : null,
    served: (name, version) =>
      serves && registry[name]?.[version] ? { version, integrity: registry[name][version] } : null,
    publish(tarball, distTag) {
      const entry = entries.find((e) => e.tarball === path.basename(tarball));
      calls.push(`publish ${entry.tag} ${distTag}`);
      if (entry.name === failPublishing) throw new Error(`npm publish ${entry.tarball} failed (exit 1)`);
      registry[entry.name] = {
        ...registry[entry.name],
        [entry.version]: integrityOf(path.join(dir, entry.tarball)),
      };
    },
  };
}

function fakeGit(tags = {}) {
  const calls = [];
  const made = {};
  return {
    calls,
    tags,
    remoteHasTag: (tag) => tag in tags,
    tag(tag, sha, message) {
      calls.push(`tag ${tag} ${sha.slice(0, 7)} "${message}"`);
      made[tag] = sha;
    },
    push(tag) {
      calls.push(`push ${tag}`);
      tags[tag] = made[tag];
    },
  };
}

const fast = { pollMs: 1, timeoutMs: 5, sleep: async () => {} };

test("publish goes in the plan's order, and tags each package once npm serves the tarball", async (t) => {
  const { dir, entries } = releaseFolder(t, [
    ['@catch.dev/core', '1.0.5'],
    ['@catch.dev/react', '0.0.5'],
    ['@catch.dev/next', '1.0.8'],
    ['@catch.dev/nest', '1.0.12', 'skip'],
  ]);
  const npm = fakeNpm(dir, entries);
  const git = fakeGit();
  const results = await publish({ dir, sha: SHA, npm, git, ...fast });
  assert.deepEqual(npm.calls, [
    'whoami',
    'publish @catch.dev/core@1.0.5 latest',
    'publish @catch.dev/react@0.0.5 latest',
    'publish @catch.dev/next@1.0.8 latest',
  ]);
  assert.deepEqual(git.calls, [
    'tag @catch.dev/core@1.0.5 aaaaaaa "@catch.dev/core 1.0.5"',
    'push @catch.dev/core@1.0.5',
    'tag @catch.dev/react@0.0.5 aaaaaaa "@catch.dev/react 0.0.5"',
    'push @catch.dev/react@0.0.5',
    'tag @catch.dev/next@1.0.8 aaaaaaa "@catch.dev/next 1.0.8"',
    'push @catch.dev/next@1.0.8',
  ]);
  assert.deepEqual(results[0], {
    tag: '@catch.dev/core@1.0.5',
    done: ['published as "latest"', 'npm serves this tarball', 'tagged aaaaaaa'],
  });
});

test('a re-run publishes only what is missing, and tags what is published but untagged', async (t) => {
  const { dir, entries } = releaseFolder(t, [
    ['@catch.dev/core', '1.0.5'],
    ['@catch.dev/react', '0.0.5'],
    ['@catch.dev/next', '1.0.8'],
  ]);
  // The first run published core and tagged it, published react, and stopped.
  const has = {
    '@catch.dev/core': { '1.0.5': entries[0].integrity },
    '@catch.dev/react': { '0.0.5': entries[1].integrity },
  };
  const npm = fakeNpm(dir, entries, { has });
  const git = fakeGit({ '@catch.dev/core@1.0.5': SHA });
  const results = await publish({ dir, sha: SHA, npm, git, ...fast });
  assert.deepEqual(npm.calls, ['whoami', 'publish @catch.dev/next@1.0.8 latest']);
  assert.deepEqual(
    git.calls.filter((c) => c.startsWith('push')),
    ['push @catch.dev/react@0.0.5', 'push @catch.dev/next@1.0.8'],
  );
  assert.deepEqual(
    results.map((r) => r.done[0]),
    ['was on npm already', 'was on npm already', 'published as "latest"'],
  );
  assert.equal(results[0].done.at(-1), 'the tag was there already');
});

test('the first failure stops publishing, so nothing that depends on the failed package goes out', async (t) => {
  const { dir, entries } = releaseFolder(t, [
    ['@catch.dev/core', '1.0.5'],
    ['@catch.dev/react', '0.0.5'],
    ['@catch.dev/next', '1.0.8'],
  ]);
  const npm = fakeNpm(dir, entries, { failPublishing: '@catch.dev/react' });
  const git = fakeGit();
  const results = [];
  await assert.rejects(
    publish({ dir, sha: SHA, npm, git, results, ...fast }),
    /npm publish catch\.dev-react-0\.0\.5\.tgz failed/,
  );
  assert.deepEqual(npm.calls, [
    'whoami',
    'publish @catch.dev/core@1.0.5 latest',
    'publish @catch.dev/react@0.0.5 latest',
  ]);
  assert.deepEqual(Object.keys(git.tags), ['@catch.dev/core@1.0.5']);
  // What the run's summary shows: what was done, where it stopped and why, what is left.
  assert.deepEqual(results, [
    {
      tag: '@catch.dev/core@1.0.5',
      done: ['published as "latest"', 'npm serves this tarball', 'tagged aaaaaaa'],
    },
    {
      tag: '@catch.dev/react@0.0.5',
      done: ['stopped: npm publish catch.dev-react-0.0.5.tgz failed (exit 1)'],
    },
    { tag: '@catch.dev/next@1.0.8', done: ['not reached'] },
  ]);
});

test("publishing fails when npm doesn't serve the version in time, or serves another tarball", async (t) => {
  const first = releaseFolder(t, [['@catch.dev/core', '1.0.5']]);
  const silent = fakeNpm(first.dir, first.entries, { serves: false });
  await assert.rejects(
    publish({ dir: first.dir, sha: SHA, npm: silent, git: fakeGit(), ...fast }),
    /npm still doesn't serve @catch\.dev\/core@1\.0\.5/,
  );

  const second = releaseFolder(t, [['@catch.dev/core', '1.0.5', 'tag']]);
  const other = fakeNpm(second.dir, second.entries, {
    has: { '@catch.dev/core': { '1.0.5': 'sha512-other' } },
  });
  const git = fakeGit();
  await assert.rejects(
    publish({ dir: second.dir, sha: SHA, npm: other, git, ...fast }),
    /npm serves a different tarball for @catch\.dev\/core@1\.0\.5/,
  );
  assert.deepEqual(git.calls, []);
});

test('publishing refuses a tarball the plan did not check, a plan for another commit, and a version npm has passed meanwhile', async (t) => {
  const { dir, entries } = releaseFolder(t, [['@catch.dev/core', '1.0.5']]);
  await assert.rejects(
    publish({ dir, sha: OTHER, npm: fakeNpm(dir, entries), git: fakeGit(), ...fast }),
    /the plan is for aaaaaaa, not bbbbbbb/,
  );

  const raced = fakeNpm(dir, entries, { has: { '@catch.dev/core': { '1.0.6': 'sha512-x' } } });
  await assert.rejects(
    publish({ dir, sha: SHA, npm: raced, git: fakeGit(), ...fast }),
    /1\.0\.5 is lower than 1\.0\.6/,
  );

  writeFileSync(path.join(dir, entries[0].tarball), 'something else');
  const npm = fakeNpm(dir, entries);
  await assert.rejects(
    publish({ dir, sha: SHA, npm, git: fakeGit(), ...fast }),
    /is not the tarball the plan checked/,
  );
  assert.deepEqual(npm.calls, ['whoami']);
});

// This repository's own packages -----------------------------------------------

const built = ['core', 'react', 'next', 'nest', 'express', 'browser-script', 'feedback'].every((name) =>
  existsSync(path.join(root, 'packages', name, 'dist')),
);
const hasYarn = spawnSync('yarn', ['--version']).status === 0;

test(
  "this repository's packages pack cleanly, and with nothing on npm all seven would publish, dependencies first",
  {
    skip:
      (!built && 'build the packages first: yarn build') ||
      (!hasYarn && 'needs yarn on the PATH: corepack enable'),
  },
  (t) => {
    const out = path.join(scratch(t), 'out');
    const result = plan({
      root,
      out,
      sha: SHA,
      repository: 'catchdotdev/js',
      npm: nothingOnNpm,
      git: noTags,
      pack: yarnPack,
      unpack: untar,
    });
    assert.deepEqual(
      result.packages.map((p) => p.problems),
      result.packages.map(() => []),
      result.packages.flatMap((p) => p.problems.map((problem) => `${p.tag}: ${problem}`)).join('\n'),
    );
    const names = result.packages.map((p) => p.name);
    assert.equal(names.length, 7);
    assert.ok(result.packages.every((p) => p.action === 'publish' && p.distTag === 'latest'));
    const before = (a, b) =>
      assert.ok(names.indexOf(a) < names.indexOf(b), `${a} before ${b}: ${names.join(', ')}`);
    for (const dependant of ['react', 'next', 'nest', 'express', 'browser-script'])
      before('@catch.dev/core', `@catch.dev/${dependant}`);
    before('@catch.dev/react', '@catch.dev/next');
  },
);
