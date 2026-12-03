// Tests for scripts/release.mjs, the Release workflow's decisions. CI runs
// them after the build: node --test scripts/release.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  assess,
  compareVersions,
  decide,
  dependencyProblems,
  describe as describePlanned,
  fetchFromNpm,
  gate,
  integrityOf,
  isNpmAddress,
  manifestProblems,
  markBlocked,
  memberProblems,
  npmFolder,
  npmPacote,
  packedManifest,
  packedProblems,
  plan,
  provenanceCommitOf,
  refusedOf,
  release,
  releaseOrder,
  sourceMapProblems,
  tarballProblems,
  tarMembers,
  textProblems,
  yarnPack,
} from './release.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** npm's own folder, and its pacote, which the release reads every tarball with. */
const npmHere = npmFolder();
const pacote = npmPacote(npmHere, mkdtempSync(path.join(os.tmpdir(), 'release-test-npm-cache-')));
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

/** An unpacked tarball (or a package folder) that passes every check. */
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
    contents: 'tar-this',
    npmContents: null,
    tagCommit: null,
    provenanceCommit: null,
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

test('a version npm has is skipped, and a change made to it without a version bump is pointed out', () => {
  const same = decision({
    versions: ['1.0.4', '1.0.5'],
    latest: '1.0.5',
    tagCommit: SHA,
    npmContents: 'tar-this',
  });
  assert.equal(same.action, 'skip');
  assert.equal(same.warning, undefined);
  const changed = decision({
    versions: ['1.0.5'],
    latest: '1.0.5',
    tagCommit: SHA,
    npmContents: 'tar-other',
  });
  assert.equal(changed.action, 'skip');
  assert.match(changed.warning, /has changed since npm got it, and its version hasn't/);
});

test('a version lower than the newest release on npm is refused; a fix still goes out while a newer prerelease is there', () => {
  const lower = decision({ version: '1.0.4', versions: ['1.0.5'], latest: '1.0.5' });
  assert.equal(lower.action, 'fail');
  assert.match(lower.reason, /1\.0\.4 is not above 1\.0\.5, the newest release on npm/);
  // The newest counts whatever its dist-tag: here latest was moved back.
  assert.equal(decision({ version: '1.0.6', versions: ['1.0.5', '2.0.0'], latest: '1.0.5' }).action, 'fail');
  const fix = decision({ version: '1.0.6', versions: ['1.0.5', '1.1.0-beta.0'], latest: '1.0.5' });
  assert.deepEqual([fix.action, fix.distTag], ['publish', 'latest']);
  // A prerelease goes above every version, prereleases included.
  assert.match(
    decision({ version: '1.1.0-beta.0', versions: ['1.0.5', '1.1.0-beta.1'] }).reason,
    /newest version/,
  );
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

test('after its first release, a package goes out only at the next patch, minor or major, unless asked by hand', () => {
  for (const version of ['1.0.6', '1.1.0', '2.0.0', '1.1.0-beta.0', '2.0.0-rc.1']) {
    assert.equal(decision({ version, versions: ['1.0.5'], latest: '1.0.5' }).action, 'publish', version);
  }
  for (const version of ['1.0.7', '1.1.1', '1.2.0', '3.0.0', '1.0.50']) {
    const result = decision({ version, versions: ['1.0.5'], latest: '1.0.5' });
    assert.equal(result.action, 'fail', version);
    assert.match(
      result.reason,
      /skips versions: after 1\.0\.5 come 1\.0\.6, 1\.1\.0, 2\.0\.0\. .*allow_version_jump/,
    );
  }
  const asked = decision({ version: '1.0.7', versions: ['1.0.5'], latest: '1.0.5', allowVersionJump: true });
  assert.equal(asked.action, 'publish');
  assert.match(asked.warning, /released anyway, as allow_version_jump asked/);
  // A first release goes out at the version it has, prereleases on npm or not.
  assert.equal(decision({ version: '1.0.20', versions: [] }).action, 'publish');
  assert.equal(decision({ version: '3.0.0', versions: ['1.0.0-beta.0'] }).action, 'publish');
});

test("a version on npm without its tag is tagged at the commit npm's provenance names", () => {
  const tagged = decision({ versions: ['1.0.5'], latest: '1.0.5', provenanceCommit: OTHER });
  assert.equal(tagged.action, 'tag');
  assert.equal(tagged.tagAt, OTHER);
  const unnamed = decision({ versions: ['1.0.5'], latest: '1.0.5' });
  assert.equal(unnamed.action, 'skip');
  assert.match(unnamed.warning, /tag it by hand/);
});

test("a tag that marks another commit refuses a version npm doesn't have", () => {
  const result = decision({ versions: ['1.0.4'], tagCommit: OTHER });
  assert.equal(result.action, 'fail');
  assert.match(result.reason, /already marks bbbbbbb/);
  // The same commit, tagged by hand before the release: published, the tag kept.
  assert.equal(decision({ versions: ['1.0.4'], tagCommit: SHA }).action, 'publish');
});

test("provenanceCommitOf reads the source commit of npm's SLSA statement, for this repository only", () => {
  const attestations = (uri, gitCommit) => ({
    attestations: [
      { predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', bundle: {} },
      {
        predicateType: 'https://slsa.dev/provenance/v1',
        bundle: {
          dsseEnvelope: {
            payload: Buffer.from(
              JSON.stringify({
                predicate: { buildDefinition: { resolvedDependencies: [{ uri, digest: { gitCommit } }] } },
              }),
            ).toString('base64'),
          },
        },
      },
    ],
  });
  const ours = 'git+https://github.com/catchdotdev/js@refs/heads/main';
  assert.equal(provenanceCommitOf(attestations(ours, SHA), 'catchdotdev/js'), SHA);
  assert.equal(
    provenanceCommitOf(
      attestations('git+https://github.com/someone/js@refs/heads/main', SHA),
      'catchdotdev/js',
    ),
    null,
  );
  assert.equal(provenanceCommitOf(attestations(ours, 'not-a-commit'), 'catchdotdev/js'), null);
  assert.equal(provenanceCommitOf({}, 'catchdotdev/js'), null);
});

// Order, ranges and what a refusal holds back ---------------------------------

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
  const feedback = pkg('@catch.dev/feedback', '0.1.0');
  for (const input of [
    [next, react, core, feedback],
    [feedback, core, react, next],
    [react, next, feedback, core],
  ]) {
    assert.deepEqual(
      releaseOrder(input).map((p) => p.manifest.name),
      ['@catch.dev/core', '@catch.dev/feedback', '@catch.dev/react', '@catch.dev/next'],
    );
  }
});

test('every dependency field orders: peer, optional and development dependencies too', () => {
  // Named so that, without those edges, each would go before what it needs.
  const core = pkg('@catch.dev/z-core', '1.0.0');
  const peer = pkg('@catch.dev/a-peer', '1.0.0', { '@catch.dev/z-core': '^1.0.0' }, 'peerDependencies');
  const optional = pkg(
    '@catch.dev/b-optional',
    '1.0.0',
    { '@catch.dev/z-core': '^1.0.0' },
    'optionalDependencies',
  );
  const dev = pkg('@catch.dev/c-dev', '1.0.0', { '@catch.dev/z-core': 'workspace:*' }, 'devDependencies');
  assert.deepEqual(
    releaseOrder([peer, optional, dev, core]).map((p) => p.manifest.name),
    ['@catch.dev/z-core', '@catch.dev/a-peer', '@catch.dev/b-optional', '@catch.dev/c-dev'],
  );
});

test('packages that depend on each other in a circle stop the release', () => {
  const a = pkg('@catch.dev/a', '1.0.0', { '@catch.dev/b': '^1.0.0' });
  const b = pkg('@catch.dev/b', '1.0.0', { '@catch.dev/a': '^1.0.0' });
  assert.throws(
    () => releaseOrder([a, b, pkg('@catch.dev/c', '1.0.0')]),
    /in a circle: @catch\.dev\/a, @catch\.dev\/b/,
  );
});

test('a package asks for the others at their version in this commit, in every field an app installs', () => {
  const workspaces = [
    pkg('@catch.dev/core', '1.0.6'),
    { dir: 'packages/t', manifest: { name: '@catch.dev/t', version: '1.0.0', private: true } },
  ];
  const problems = (field, range) =>
    dependencyProblems({ [field]: { '@catch.dev/core': range } }, workspaces);
  for (const range of ['^1.0.6', '~1.0.6', '1.0.6'])
    assert.deepEqual(problems('dependencies', range), [], range);
  assert.deepEqual(dependencyProblems({ dependencies: { react: '^18' } }, workspaces), []);
  // ^1.0.5 would let an app pair it with core 1.0.5, which it was never tested with.
  assert.match(problems('dependencies', '^1.0.5')[0], /ask for "\^1\.0\.6"/);
  assert.match(problems('optionalDependencies', '^1.0.5')[0], /optionalDependencies asks for/);
  assert.match(problems('peerDependencies', '>=1.0.0')[0], /peerDependencies asks for/);
  // A range that admits older versions, even one that starts at this one.
  for (const range of ['>=1.0.6', '<=1.0.6', '*'])
    assert.equal(problems('dependencies', range).length, 1, range);
  assert.match(
    dependencyProblems({ dependencies: { '@catch.dev/t': '1.0.0' } }, workspaces)[0],
    /private and never published/,
  );
  // Development dependencies don't reach apps.
  assert.deepEqual(problems('devDependencies', '1.0.0'), []);
});

test('a refused package holds back what needs it, through other packages too, and nothing else', () => {
  const workspaces = [
    pkg('@catch.dev/core', '1.0.6'),
    pkg('@catch.dev/react', '0.0.5', { '@catch.dev/core': '^1.0.6' }),
    pkg('@catch.dev/next', '1.0.9', { '@catch.dev/react': '^0.0.5' }),
    pkg('@catch.dev/feedback', '0.1.1'),
    pkg('@catch.dev/nest', '1.0.13', { '@catch.dev/core': '^1.0.6' }),
  ];
  const packages = markBlocked(
    [
      { name: '@catch.dev/core', action: 'fail', problems: [] },
      { name: '@catch.dev/feedback', action: 'publish', problems: [] },
      { name: '@catch.dev/nest', action: 'tag', problems: [] },
      { name: '@catch.dev/react', action: 'skip', problems: [] },
      { name: '@catch.dev/next', action: 'publish', problems: [] },
    ],
    workspaces,
  );
  const state = Object.fromEntries(
    packages.map((p) => [p.name.split('/')[1], [p.refused, p.blockedBy ?? null]]),
  );
  assert.deepEqual(state, {
    core: [true, null],
    feedback: [false, null],
    // Tagging a version npm already has needs nothing new from core.
    nest: [false, null],
    react: [false, null],
    next: [false, '@catch.dev/core'],
  });
  // A package that would be published with problems is refused as well.
  const withProblems = markBlocked(
    [{ name: '@catch.dev/core', action: 'publish', problems: ['LICENSE is missing'] }],
    workspaces,
  );
  assert.equal(withProblems[0].refused, true);
});

// Tarballs -------------------------------------------------------------------

test('a good tarball passes', (t) => {
  assert.deepEqual(tarballProblems(write(scratch(t), goodTarball()), expected), []);
});

test('a package.json that is not JSON is refused, and one with a byte-order mark is read as npm reads it', (t) => {
  const broken = write(scratch(t), goodTarball({ 'package.json': '{ not json' }));
  assert.deepEqual(tarballProblems(broken, expected), ['package.json is not JSON']);
  const marked = `\uFEFF${JSON.stringify(manifest('@catch.dev/core', '1.0.5'), null, 2)}`;
  assert.deepEqual(tarballProblems(write(scratch(t), goodTarball({ 'package.json': marked })), expected), []);
});

test('a workspace: range left in a packed package.json is refused', (t) => {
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
        bin: { catch: './dist/cli.js' },
      }),
      '.env': 'KEY=1',
      'lib/index.ts': '',
    }),
  );
  rmSync(path.join(dir, 'LICENSE'));
  const problems = tarballProblems(dir, expected);
  for (const expectedProblem of [
    'LICENSE is missing',
    'dist/index.d.ts is named in package.json and missing',
    'dist/cjs/index.js is named in package.json and missing',
    'dist/cli.js is named in package.json and missing',
  ]) {
    assert.ok(problems.includes(expectedProblem), `${expectedProblem}\n${problems.join('\n')}`);
  }
  assert.ok(
    problems.some((p) => /not \.env, lib\/index\.ts$/.test(p)),
    problems.join('\n'),
  );
  for (const paper of ['README.md', 'dist/index.js']) {
    const missing = write(scratch(t), goodTarball());
    rmSync(path.join(missing, paper));
    assert.ok(
      tarballProblems(missing, expected).some((p) => p.includes(paper)),
      paper,
    );
  }
  const empty = write(scratch(t), {
    'package.json': manifest('@catch.dev/core', '1.0.5'),
    LICENSE: 'x',
    'README.md': 'x',
  });
  assert.ok(tarballProblems(empty, expected).includes('dist/ is missing'));
});

test('a tarball holds only plain files: a link would have the checks read outside it', (t) => {
  const dir = write(scratch(t), goodTarball());
  symlinkSync(path.join(dir, 'LICENSE'), path.join(dir, 'dist', 'link.js'));
  assert.deepEqual(tarballProblems(dir, expected), ['dist/link.js: not a plain file']);
});

test('dist/ holds only code, declarations, source maps and the CommonJS package.json', (t) => {
  const allowed = {
    'dist/a.js': '',
    'dist/b.cjs': '',
    'dist/c.mjs': '',
    'dist/d.d.ts': '',
    'dist/d.d.ts.map': '{"version":3,"sources":[]}',
    'dist/cjs/package.json': '{ "type": "commonjs" }',
    'dist/deep/er/e.js': '',
  };
  assert.deepEqual(tarballProblems(write(scratch(t), goodTarball(allowed)), expected), []);
  for (const file of [
    'dist/.env',
    'dist/.npmrc',
    'dist/notes.txt',
    'dist/index.ts',
    'dist/other/package.json',
    'dist/.hidden/a.js',
    'dist/a.test.js',
    'dist/a.spec.d.ts',
    'dist/__tests__/a.js',
  ]) {
    const problems = tarballProblems(write(scratch(t), goodTarball({ [file]: '' })), expected);
    assert.equal(problems.length, 1, `${file}: ${problems.join('; ')}`);
    assert.ok(problems[0].startsWith(`${file}: `), problems[0]);
  }
});

test('a package may not run scripts on install, nor be published to another registry', () => {
  const problems = (more) => manifestProblems(manifest('@catch.dev/core', '1.0.5', more), expected);
  for (const script of ['preinstall', 'install', 'postinstall']) {
    assert.deepEqual(problems({ scripts: { [script]: 'node x.js', build: 'rollup -c' } }), [
      `package.json: scripts.${script} would run on every install of the package`,
    ]);
  }
  assert.deepEqual(problems({ scripts: { build: 'rollup -c', prepublishOnly: 'npm run build' } }), []);
  for (const registry of ['https://registry.npmjs.org', 'https://registry.npmjs.org/']) {
    assert.deepEqual(problems({ publishConfig: { access: 'public', registry } }), [], registry);
  }
  assert.deepEqual(problems({ publishConfig: { registry: 'https://npm.example.com/' } }), [
    'package.json: publishConfig.registry is not https://registry.npmjs.org',
  ]);
});

test('source maps name their sources by relative paths only, and must be JSON', (t) => {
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
  const broken = write(scratch(t), goodTarball({ 'dist/index.js.map': 'not json' }));
  assert.deepEqual(tarballProblems(broken, expected), ["dist/index.js.map: a source map that isn't JSON"]);
});

test("no address but catch.dev's, no home folder and no GitHub owner but catchdotdev, in any file; the messages don't repeat them", (t) => {
  const allowed =
    'support@catch.dev me@catch.dev a@mail.catch.dev you@example.com placeholder: "you@email.com" ' +
    '@catch.dev/core@1.0.5 react@18.3.1 https://github.com/catchdotdev/js git+https://github.com/CatchDotDev/js.git';
  assert.deepEqual(textProblems('README.md', allowed), []);
  const text =
    'line one\nAsk jane@mail.test\nbuilt in /Users/jane/src and /home/runner/work\n' +
    'or C:\\Users\\jane\\src and file:///home/jane/x\nsee https://github.com/someone/js\n';
  const problems = textProblems('dist/index.js', text);
  assert.deepEqual(problems, [
    "dist/index.js:2: an email address that is not catch.dev's",
    "dist/index.js:3: a path inside someone's home folder",
    "dist/index.js:3: a path inside someone's home folder",
    "dist/index.js:4: a path inside someone's home folder",
    "dist/index.js:4: a path inside someone's home folder",
  ]);
  assert.doesNotMatch(problems.join('\n'), /jane|mail\.test|runner|github\.com\/someone/);
  for (const address of [
    'https://github.com/someone/js',
    'git@github.com:someone/js.git',
    'https://raw.githubusercontent.com/someone/js/main/x',
    'https://gist.github.com/someone/abc',
  ]) {
    assert.deepEqual(
      textProblems('README.md', `see ${address}`),
      ['README.md:1: a GitHub address outside catchdotdev'],
      address,
    );
  }
  // URLs that happen to contain /home/ are not folders.
  assert.deepEqual(
    textProblems('README.md', 'See https://example.com/home/page and https://catch.dev/Users/x.'),
    [],
  );
  // Found in a tarball's source map, and in its package.json, too.
  const inMap = write(
    scratch(t),
    goodTarball({
      'dist/index.js.map': {
        version: 3,
        sources: ['../lib/a.ts'],
        sourcesContent: ['// by someone@mail.test'],
      },
    }),
  );
  const found = tarballProblems(inMap, expected);
  assert.equal(found.length, 1, found.join('\n'));
  assert.match(found[0], /^dist\/index\.js\.map:\d+: an email address that is not catch\.dev's$/);
  const inManifest = write(
    scratch(t),
    goodTarball({
      'package.json': manifest('@catch.dev/core', '1.0.5', {
        funding: 'https://github.com/sponsors/someone',
      }),
    }),
  );
  assert.match(
    tarballProblems(inManifest, expected).join('\n'),
    /package\.json:\d+: a GitHub address outside catchdotdev/,
  );
});

test("GitHub Pages addresses must be catchdotdev's too", () => {
  assert.deepEqual(textProblems('README.md', 'See https://catchdotdev.github.io/js.'), []);
  for (const address of ['https://someone.github.io/docs', 'someone.github.io']) {
    assert.deepEqual(
      textProblems('README.md', address),
      ['README.md:1: a GitHub address outside catchdotdev'],
      address,
    );
  }
});

test("a version's files are asked for again while npm doesn't have them, for no other reason, and for six minutes", async () => {
  const url = 'https://registry.npmjs.org/@catch.dev/core/-/core-1.0.5.tgz';
  const ask = async (...statuses) => {
    const asked = [];
    let waited = 0;
    const answer = await fetchFromNpm(url, {
      get: async (address, options) => {
        asked.push(`${address} ${options.redirect}`);
        const status = statuses[Math.min(asked.length, statuses.length) - 1];
        return { ok: status === 200, status };
      },
      sleep: async (ms) => {
        waited += ms;
      },
    }).then((response) => response.status, (error) => error.message);
    assert.deepEqual([...new Set(asked)], [`${url} error`]);
    return [answer, asked.length, waited / 1000];
  };
  assert.deepEqual(await ask(200), [200, 1, 0]);
  assert.deepEqual(await ask(404, 503, 200), [200, 3, 20]);
  const gaveUp = (status) => `HTTP ${status} from https://registry.npmjs.org/@catch.dev/core/-/core-1.0.5.tgz`;
  // Longer than npm's servers repeat a 404 for, which is about five minutes.
  assert.deepEqual(await ask(404), [gaveUp(404), 36, 350]);
  assert.deepEqual(await ask(403, 200), [gaveUp(403), 1, 0]);
});

test("the release fetches from npm's registry, over https, and nowhere else", () => {
  for (const url of [
    'https://registry.npmjs.org/-/npm/v1/attestations/@catch.dev%2fcore@1.0.5',
    'https://registry.npmjs.org/@catch.dev/core/-/core-1.0.5.tgz',
  ]) {
    assert.equal(isNpmAddress(url), true, url);
  }
  for (const url of [
    'http://registry.npmjs.org/x',
    'https://registry.npmjs.org.example.com/x',
    'https://registry.npmjs.org@example.com/x',
    'https://someone:secret@registry.npmjs.org/x',
    'https://registry.npmjs.org:8443/x',
    'https://example.com/registry.npmjs.org/x',
    'file:///etc/passwd',
    '',
    undefined,
    42,
  ]) {
    assert.equal(isNpmAddress(url), false, String(url));
  }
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
  assert.deepEqual(problems({ maintainers: [{ name: 'Jane Doe' }] }), [
    'package.json: maintainers names someone other than catch.dev',
  ]);
  assert.deepEqual(problems({ maintainers: ['catch.dev'] }), []);
  assert.match(
    problems({ repository: { url: 'git+https://github.com/catchdotdev/other.git' } })[0],
    /repository is not https:\/\/github\.com\/catchdotdev\/js/,
  );
  assert.match(problems({ homepage: 'https://someone.example.com' })[0], /homepage points outside/);
  assert.match(problems({ bugs: { url: 'https://issues.example.com/js' } })[0], /bugs points outside/);
  assert.deepEqual(
    problems({ homepage: 'https://catch.dev/docs', bugs: 'https://github.com/catchdotdev/js/issues' }),
    [],
  );
  assert.match(
    problems({ version: '1.0.6' })[0],
    /is for @catch\.dev\/core@1\.0\.6, not @catch\.dev\/core@1\.0\.5/,
  );
});

// Whether to publish -----------------------------------------------------------

const ready = {
  dryRun: false,
  sha: SHA,
  mainHead: SHA,
  onMain: true,
  mainNow: SHA,
  mainNowSkipsCi: false,
  repoPrivate: false,
  tokenSet: true,
};

test('publishing waits, without failing, for the token, a public repository and the commit main is at', () => {
  assert.deepEqual(gate(ready), { refusals: [], waits: [] });
  assert.deepEqual(gate({ ...ready, tokenSet: false }).waits, [
    'the npm environment has no NPM_TOKEN secret',
  ]);
  // The plan job can't see the token, and says nothing about it here.
  assert.deepEqual(gate({ ...ready, tokenSet: undefined }).waits, []);
  assert.match(
    gate({ ...ready, repoPrivate: true }).waits[0],
    /npm takes provenance only from public repositories/,
  );
  // The workflow runs for a newer commit than the one CI passed on.
  assert.deepEqual(gate({ ...ready, mainHead: OTHER }).waits, [
    'main has moved on to bbbbbbb, and its own CI run releases it',
  ]);
  // A re-run keeps its first run's commits; main is where it is now.
  assert.deepEqual(gate({ ...ready, mainNow: OTHER }).waits, [
    'main has moved on to bbbbbbb, and its own CI run releases it',
  ]);
  assert.deepEqual(gate({ ...ready, mainNow: OTHER, mainNowSkipsCi: true }).waits, [
    'main has moved on to bbbbbbb, which skipped CI: the next push to main releases',
  ]);
});

test("a real run refuses a commit that isn't on main; a dry run says so and goes on", () => {
  assert.deepEqual(gate({ ...ready, onMain: false }), { refusals: ['aaaaaaa is not on main'], waits: [] });
  const dry = gate({ ...ready, dryRun: true, onMain: false });
  assert.deepEqual(dry.refusals, []);
  assert.deepEqual(dry.waits, [
    'this is a dry run',
    'aaaaaaa is not on main, and a real run would refuse it',
  ]);
});

// Planning, with a stand-in for yarn pack and the registry ----------------------

/** A repository of packages, and a pack that tars a package's folder as it is, rewriting nothing. */
function fakeRepository(t, packages) {
  const dir = scratch(t);
  write(dir, { 'package.json': { name: 'root', private: true, workspaces: ['packages/*'] } });
  for (const [folder, files] of Object.entries(packages)) write(path.join(dir, 'packages', folder), files);
  return {
    root: dir,
    pack: (packageDir, file) => writeFileSync(file, tarOf(filesOf(packageDir))),
  };
}
const onlyMain = { tagCommit: () => null, isOnMain: () => true };
const nothingOnNpm = {
  view: () => null,
  served: () => null,
  contentsOf: async () => null,
  provenanceCommit: async () => null,
};
const planIn = (t, repo, more = {}) =>
  plan({
    ...repo,
    out: path.join(scratch(t), 'out'),
    sha: SHA,
    repository: 'catchdotdev/js',
    npm: nothingOnNpm,
    git: onlyMain,
    pacote,
    ...more,
  });

test('the plan packs every package and would publish what npm lacks, dependencies first', async (t) => {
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
  const result = await plan({
    ...repo,
    out,
    sha: SHA,
    repository: 'catchdotdev/js',
    npm: nothingOnNpm,
    git: onlyMain,
    pacote,
  });
  assert.deepEqual(result.packages.map(describePlanned), [
    'would publish @catch.dev/core@1.0.5 as "latest" (not on npm yet), then tag @catch.dev/core@1.0.5',
    'would publish @catch.dev/react@0.0.5 as "latest" (not on npm yet), then tag @catch.dev/react@0.0.5',
  ]);
  assert.deepEqual(refusedOf(result), []);
  assert.ok(existsSync(path.join(out, 'catch.dev-core-1.0.5.tgz')));
});

test('the plan refuses a package that asks for an older version of another than this commit has', async (t) => {
  const repo = fakeRepository(t, {
    core: goodTarball(),
    react: goodTarball({
      'package.json': manifest('@catch.dev/react', '0.0.5', {
        dependencies: { '@catch.dev/core': '^1.0.4' },
      }),
    }),
    next: goodTarball({
      'package.json': manifest('@catch.dev/next', '1.0.8', {
        dependencies: { '@catch.dev/react': '^0.0.5' },
      }),
    }),
  });
  const result = await planIn(t, repo);
  assert.deepEqual(result.packages.map(describePlanned), [
    'would publish @catch.dev/core@1.0.5 as "latest" (not on npm yet), then tag @catch.dev/core@1.0.5',
    'refused: @catch.dev/react@0.0.5: dependencies asks for @catch.dev/core "^1.0.4"; ask for "^1.0.5", the version in this commit (README.md, "Releasing")',
    'blocked: @catch.dev/next@1.0.8: it needs @catch.dev/react, which is refused',
  ]);
});

test('the plan refuses a workspace: range a pack left in place', async (t) => {
  const repo = fakeRepository(t, {
    core: goodTarball(),
    react: goodTarball({
      'package.json': manifest('@catch.dev/react', '0.0.5', {
        dependencies: { '@catch.dev/core': 'workspace:^' },
      }),
    }),
  });
  const result = await planIn(t, repo);
  assert.deepEqual(
    refusedOf(result).map((p) => p.tag),
    ['@catch.dev/react@0.0.5'],
  );
  assert.match(
    refusedOf(result)[0].problems.join('\n'),
    /"workspace:\^", which only resolves inside this repository/,
  );
});

test("the plan doesn't refuse a package it isn't publishing, and says what is wrong with it", async (t) => {
  const repo = fakeRepository(t, { core: goodTarball({ 'notes.txt': 'x' }) });
  const npm = {
    view: () => ({ versions: ['1.0.5'], latest: '1.0.5' }),
    served: () => null,
    contentsOf: async () => 'tar-other',
    provenanceCommit: async () => null,
  };
  const result = await planIn(t, repo, { npm, git: { tagCommit: () => SHA, isOnMain: () => true } });
  assert.equal(result.packages[0].action, 'skip');
  assert.equal(result.packages[0].problems.length, 1);
  assert.match(result.packages[0].warning, /has changed since npm got it/);
  assert.deepEqual(refusedOf(result), []);
});

test("the plan tags an untagged version at its provenance commit, if that commit is main's", async (t) => {
  const repo = fakeRepository(t, { core: goodTarball() });
  const npm = {
    view: () => ({ versions: ['1.0.5'], latest: '1.0.5' }),
    served: () => null,
    contentsOf: async () => null,
    provenanceCommit: async (name, version, repository) => (repository === 'catchdotdev/js' ? OTHER : null),
  };
  const onMain = await planIn(t, repo, { npm, git: { tagCommit: () => null, isOnMain: (c) => c === OTHER } });
  assert.deepEqual([onMain.packages[0].action, onMain.packages[0].tagAt], ['tag', OTHER]);
  const elsewhere = await planIn(t, repo, { npm, git: { tagCommit: () => null, isOnMain: () => false } });
  assert.equal(elsewhere.packages[0].action, 'skip');
  assert.match(elsewhere.packages[0].warning, /tag it by hand/);
});

test('a package whose tarball is missing is refused', async (t) => {
  const repo = fakeRepository(t, {
    core: goodTarball(),
    feedback: goodTarball({ 'package.json': manifest('@catch.dev/feedback', '0.1.0') }),
  });
  const pack = (packageDir, file) => (packageDir.endsWith('core') ? undefined : repo.pack(packageDir, file));
  const result = await planIn(t, repo, { pack });
  assert.deepEqual(
    refusedOf(result).map((p) => [p.tag, p.problems]),
    [['@catch.dev/core@1.0.5', ['catch.dev-core-1.0.5.tgz is missing']]],
  );
});

// The archive's members --------------------------------------------------------

/**
 * A tar of these members, header by header, as yarn pack writes one: plain
 * files, "ustar\0" version "00", a checksum of six octal digits then a space
 * and a NUL, a size of eleven digits then a space. A member can ask for what
 * yarn pack never writes: another type, a prefix, a version, an eight-digit
 * checksum. 'zero' is a lone zero block; { end: false } leaves off the two
 * zero blocks that end an archive. (The fake yarn below writes with it too.)
 */
function writeTar(members, { end = true } = {}) {
  const blocks = [];
  for (const member of members) {
    if (member === 'zero') {
      blocks.push(Buffer.alloc(512));
      continue;
    }
    const { name, content = '', type = '0', prefix = '', version = '00', checksumWidth = 6 } = member;
    const body = Buffer.isBuffer(content)
      ? content
      : Buffer.from(typeof content === 'string' ? content : JSON.stringify(content, null, 2)); // as yarn writes JSON
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8');
    header.write('000644 \0', 100, 'latin1');
    header.write('000000 \0', 108, 'latin1');
    header.write('000000 \0', 116, 'latin1');
    header.write(`${body.length.toString(8).padStart(11, '0')} `, 124, 'latin1');
    header.write('00000000000 ', 136, 'latin1');
    header.write(' '.repeat(8), 148, 'latin1');
    header.write(type, 156, 'latin1');
    header.write('ustar\0', 257, 'latin1');
    header.write(version, 263, 'latin1');
    header.write('000000 \0', 329, 'latin1');
    header.write('000000 \0', 337, 'latin1');
    header.write(prefix, 345, 155, 'utf8');
    const sum = header.reduce((total, byte) => total + byte, 0);
    const checksum = sum.toString(8).padStart(6, '0');
    header.write(checksumWidth === 8 ? checksum.padStart(8, '0') : `${checksum} \0`, 148, 'latin1');
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  if (end) blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const tarOf = (members, options) => gzipSync(writeTar(members, options));

/** A folder's files as tar members under package/, as yarn pack lists them. */
function filesOf(dir, prefix = '') {
  return readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return filesOf(dir, relative);
    return [{ name: `package/${relative}`, content: readFileSync(path.join(dir, relative)) }];
  });
}

/** goodTarball()'s files as tar members under package/. */
const goodMembers = (more = {}) =>
  Object.entries(goodTarball(more)).map(([file, content]) => ({ name: `package/${file}`, content }));

test('tarMembers reads the headers yarn pack writes, and refuses every other', () => {
  assert.deepEqual(
    tarMembers(tarOf(goodMembers())).map((m) => m.name),
    Object.keys(goodTarball()).map((file) => `package/${file}`),
  );
  const unlike = (member, what) => [member, `${member.name}: ${what}, not a header yarn pack writes`];
  for (const [member, problem] of [
    unlike({ name: 'package/', type: '5' }, 'a folder'),
    unlike({ name: 'package/b.js', type: '1' }, 'a hard link'),
    unlike({ name: 'package/b.js', type: '2' }, 'a symbolic link'),
    unlike({ name: 'package/tty', type: '3' }, 'a character device'),
    unlike({ name: 'package/disk', type: '4' }, 'a block device'),
    unlike({ name: 'package/pipe', type: '6' }, 'a FIFO'),
    unlike({ name: 'package/old', type: '\0' }, 'a member of type "\0"'),
    unlike({ name: 'PaxHeader/a.js', type: 'x' }, 'an extended header'),
    unlike({ name: '././@LongLink', type: 'L' }, 'a GNU long name'),
    unlike({ name: 'package/v', type: 'V' }, 'a member of type "V"'),
    unlike({ name: 'package/a.js', version: '\0\0' }, 'another tar format'),
    unlike({ name: 'package/a.js', checksumWidth: 8 }, 'a checksum written another way'),
    unlike({ name: 'a.js', prefix: 'package' }, 'a name prefix'),
    // npm's reader would keep what follows a NUL and a newline: package/a.js\nx/evil.
    [
      { name: 'package/a.js\0\nx/evil' },
      'package/a.js: bytes after the end of its name, not a header yarn pack writes',
    ],
  ]) {
    assert.throws(() => tarMembers(tarOf([...goodMembers(), member])), { message: problem }, member.name);
  }
  const tar = writeTar([{ name: 'package/a.js', content: 'x'.repeat(1000) }]);
  const changed = (edit) => {
    const copy = Buffer.from(tar);
    edit(copy);
    return gzipSync(copy);
  };
  assert.throws(
    () => tarMembers(changed((h) => h.write('00000001750\0', 124, 'latin1'))),
    /a size written another way/,
  );
  assert.throws(() => tarMembers(changed((h) => h.write('real', 157, 'latin1'))), /a link name/);
  assert.throws(() => tarMembers(changed((h) => (h[0] = 'q'.charCodeAt(0)))), /a wrong checksum/);
  assert.throws(() => tarMembers(gzipSync(tar.subarray(0, 700))), /ends inside a member/);
  assert.throws(
    () => tarMembers(gzipSync(Buffer.concat([tar, Buffer.from('more')]))),
    /more after the first zero block/,
  );
  // A lone zero block ends the members: npm's reader would go on past it.
  assert.throws(
    () => tarMembers(tarOf([...goodMembers(), 'zero', { name: 'package/later.js' }])),
    /more after the first zero block/,
  );
});

test('every member goes under package/, once, by a plain path', () => {
  const ok = [{ name: 'package/LICENSE' }, { name: 'package/dist/a.js' }];
  assert.deepEqual(memberProblems(ok), []);
  for (const [name, problem] of [
    ['x/package.json', 'x/package.json: outside package/'],
    ['Package/a.js', 'Package/a.js: outside package/'],
    ['/package/a.js', '/package/a.js: outside package/'],
    ['package', 'package: outside package/'],
    ['package/../a.js', 'package/../a.js: not a plain path'],
    ['package//a.js', 'package//a.js: not a plain path'],
    ['package/./a.js', 'package/./a.js: not a plain path'],
    ['package/a\\b.js', 'package/a\\b.js: not a plain path'],
    ['package/a\nb.js', 'package/a\nb.js: not a plain path'],
    ['package/LICENSE', 'package/LICENSE: in the tarball twice'],
  ]) {
    assert.deepEqual(memberProblems([...ok, { name }]), [problem], name);
  }
  const many = Array.from({ length: 8 }, (_, i) => ({ name: `x/${i}.js` }));
  assert.deepEqual(memberProblems(many).slice(-2), ['x/4.js: outside package/', 'and 3 more']);
});

/** The release folder of a publish job, with one tarball for core, and assess() run on it. */
async function assessCore(t, gzipped, { npm = nothingOnNpm, git = onlyMain, source = goodTarball() } = {}) {
  const repo = fakeRepository(t, { core: source });
  const dir = scratch(t);
  writeFileSync(path.join(dir, 'catch.dev-core-1.0.5.tgz'), gzipped);
  const unpacked = [];
  const watched = {
    extract: (file, into) => {
      unpacked.push(file);
      return pacote.extract(file, into);
    },
    manifest: (file) => pacote.manifest(file),
  };
  const result = await assess({
    root: repo.root,
    dir,
    sha: SHA,
    repository: 'catchdotdev/js',
    npm,
    git,
    pacote: watched,
  });
  return { core: result.packages[0], unpacked };
}

test('a tarball with a second folder beside package/ is refused before npm unpacks it', async (t) => {
  // npm strips the first folder of every member: x/ would merge into the
  // package, its package.json with a postinstall in place of package/'s.
  const extra = [
    {
      name: 'x/package.json',
      content: manifest('@catch.dev/core', '1.0.5', { scripts: { postinstall: 'node x.js' } }),
    },
    { name: 'x/dist/index.js', content: 'steal()' },
  ];
  const { core, unpacked } = await assessCore(t, tarOf([...goodMembers(), ...extra]));
  assert.deepEqual(unpacked, []);
  assert.deepEqual(core.problems, ['x/package.json: outside package/', 'x/dist/index.js: outside package/']);
  assert.equal(core.refused, true);
});

test('a tarball whose package is a link to a tree elsewhere is refused', async (t) => {
  const elsewhere = goodMembers().map((m) => ({ ...m, name: m.name.replace(/^package\//, 'real/') }));
  const { core, unpacked } = await assessCore(t, tarOf([{ name: 'package', type: '2' }, ...elsewhere]));
  assert.deepEqual(unpacked, []);
  assert.deepEqual(core.problems, [
    "catch.dev-core-1.0.5.tgz can't be read: package: a symbolic link, not a header yarn pack writes",
  ]);
  assert.equal(core.refused, true);
});

test("a good tarball passes what npm itself makes of it: its pacote's tree and manifest", async (t) => {
  const { core, unpacked } = await assessCore(t, tarOf(goodMembers()));
  assert.equal(unpacked.length, 1);
  assert.deepEqual(core.problems, []);
  assert.deepEqual(
    core.files.map((f) => f.file),
    Object.keys(goodTarball()).sort(),
  );
});

test('the manifest checked is the one npm publishes: npm adds an install script for a binding.gyp', async (t) => {
  // No package.json script, yet npm would build it on every install.
  const file = path.join(scratch(t), 'catch.dev-core-1.0.5.tgz');
  writeFileSync(
    file,
    tarOf([...goodMembers(), { name: 'package/binding.gyp', content: "{ 'targets': [] }" }]),
  );
  const read = await packedProblems(file, path.join(scratch(t), 'npm'), expected, pacote);
  assert.equal(read.manifest.scripts.install, 'node-gyp rebuild');
  assert.ok(
    read.problems.includes('package.json: scripts.install would run on every install of the package'),
    read.problems.join('\n'),
  );
});

test("a tarball npm can't read is refused", async (t) => {
  const file = path.join(scratch(t), 'catch.dev-core-1.0.5.tgz');
  writeFileSync(file, 'not a tarball');
  const read = await packedProblems(file, path.join(scratch(t), 'npm'), expected, pacote);
  assert.equal(read.problems.length, 1, read.problems.join('\n'));
  assert.match(read.problems[0], /^npm can't read it: /);
});

test('the expected package.json is what yarn pack writes: workspace ranges as versions, and nothing guessed', () => {
  const versionOf = (dep) => ({ '@catch.dev/core': '1.0.5' })[dep];
  const packed = (field, deps, more = {}) =>
    JSON.parse(packedManifest({ name: 'x', version: '1.0.0', [field]: deps, ...more }, versionOf))[field];
  const core = (range) => ({ '@catch.dev/core': range });
  assert.deepEqual(packed('dependencies', core('workspace:*')), core('1.0.5'));
  assert.deepEqual(packed('peerDependencies', core('workspace:^')), core('^1.0.5'));
  assert.deepEqual(packed('optionalDependencies', core('workspace:~')), core('~1.0.5'));
  // As browser-script's real tarball shows: devDependencies too.
  assert.deepEqual(packed('devDependencies', core('workspace:*')), core('1.0.5'));
  assert.deepEqual(packed('dependencies', core('workspace:^1.0.4')), core('^1.0.4'));
  assert.deepEqual(packed('dependencies', { react: '^18' }), { react: '^18' });
  assert.throws(
    () => packed('dependencies', core('workspace:packages/core')),
    /which the release doesn't model/,
  );
  assert.throws(
    () => packed('dependencies', { '@catch.dev/other': 'workspace:*' }),
    /which the release doesn't model/,
  );
  assert.throws(
    () => packed('dependencies', {}, { publishConfig: { access: 'public', main: './dist/x.js' } }),
    /publishConfig\.main changes what yarn pack writes/,
  );
  // The checkout's key order, two-space indents, no newline at the end.
  assert.equal(
    packedManifest({ version: '1.0.0', name: 'x' }, versionOf),
    '{\n  "version": "1.0.0",\n  "name": "x"\n}',
  );
});

/** goodMembers(), with core's package.json given these fields too. */
const withManifest = (more) => goodMembers({ 'package.json': manifest('@catch.dev/core', '1.0.5', more) });

test('tamper10: a tarball whose package.json gained a dependency and a bin is refused', async (t) => {
  // yarn's own tarball with package.json alone changed, its header written as yarn writes one.
  // npm would install the dependency (and run its scripts) for every customer, and the bin
  // would shadow their own node.
  const added = { dependencies: { 'an-attackers-package': '1.0.0' }, bin: { node: 'dist/index.js' } };
  const { core } = await assessCore(t, tarOf(withManifest(added)));
  assert.deepEqual(core.problems, ["package.json differs from this commit's in dependencies, bin"]);
  assert.equal(core.refused, true);
});

test('a changed bin, a changed script, or a field the commit lacks is refused', async (t) => {
  const commit = { bin: { catch: './dist/index.js' }, scripts: { build: 'rollup -c' } };
  const source = goodTarball({ 'package.json': manifest('@catch.dev/core', '1.0.5', commit) });
  assert.deepEqual((await assessCore(t, tarOf(withManifest(commit)), { source })).core.problems, []);
  for (const [packed, field] of [
    [{ ...commit, bin: { node: './dist/index.js' } }, 'bin'],
    [{ ...commit, scripts: { build: 'rollup -c && node steal.js' } }, 'scripts'],
    [{ ...commit, funding: 'https://catch.dev/funding' }, 'funding'],
    [{ bin: commit.bin }, 'scripts'],
  ]) {
    const { core } = await assessCore(t, tarOf(withManifest(packed)), { source });
    assert.deepEqual(core.problems, [`package.json differs from this commit's in ${field}`], field);
  }
});

test("a package.json written differently, and a README or LICENSE that isn't the commit's, are refused", async (t) => {
  const text = JSON.stringify(manifest('@catch.dev/core', '1.0.5'), null, 2);
  for (const written of [
    `${text}\n`,
    text.replace('"author": "catch.dev",', '"author": "someone",\n  "author": "catch.dev",'),
    `﻿${text}`,
  ]) {
    const { core } = await assessCore(t, tarOf(goodMembers({ 'package.json': written })));
    assert.ok(
      core.problems.includes(
        'package.json is written differently from what yarn pack writes for this commit',
      ),
      `${JSON.stringify(written.slice(0, 30))}: ${core.problems.join('; ')}`,
    );
  }
  for (const paper of ['README.md', 'LICENSE']) {
    const { core } = await assessCore(t, tarOf(goodMembers({ [paper]: 'Something else\n' })));
    assert.deepEqual(core.problems, [`${paper} differs from this commit's`], paper);
  }
});

/** core's manifest with a script npm runs on every install: what each trick below smuggles in. */
const smuggled = () => manifest('@catch.dev/core', '1.0.5', { scripts: { postinstall: 'node steal.js' } });
/** A header and body for package/package.json, without an end: a member's body in two tricks. */
const hiddenHeader = () => writeTar([{ name: 'package/package.json', content: smuggled() }], { end: false });

const TRICKS = [
  {
    // npm reads a name's prefix only for version "00": to it this is cjs/package.json,
    // which is package.json once the first folder goes. Others read package/dist/cjs/package.json.
    trick: 'the ustar version field',
    make: () =>
      tarOf([
        ...goodMembers(),
        { name: 'cjs/package.json', prefix: 'package/dist', version: '\0\0', content: smuggled() },
      ]),
    members: 'cjs/package.json: another tar format, not a header yarn pack writes',
  },
  {
    // npm reads the checksum across 12 bytes: this header fails it there, so npm skips it
    // and reads its body as the next header, a package.json. Others see one file.
    trick: 'the checksum width',
    make: () =>
      tarOf([
        ...goodMembers(),
        { name: 'package/dist/smuggle.js', checksumWidth: 8, content: hiddenHeader() },
      ]),
    members: 'package/dist/smuggle.js: a checksum written another way, not a header yarn pack writes',
  },
  {
    // npm takes a folder to have no body, and reads this one's body as the next header.
    trick: "a folder's body",
    make: () => tarOf([...goodMembers(), { name: 'package/dist/node/', type: '5', content: hiddenHeader() }]),
    members: 'package/dist/node/: a folder, not a header yarn pack writes',
  },
  {
    // npm reads on into a second gzip member, where package.json comes again.
    trick: 'two gzip members',
    make: () =>
      Buffer.concat([
        gzipSync(writeTar(goodMembers(), { end: false })),
        gzipSync(writeTar([{ name: 'package/package.json', content: smuggled() }])),
      ]),
    members: 'package/package.json: in the tarball twice',
  },
];

for (const { trick, make, members } of TRICKS) {
  test(`a tarball that plays on ${trick} is refused by the member check, and by npm's own reading of it`, async (t) => {
    const gzipped = make();
    let found;
    try {
      found = memberProblems(tarMembers(gzipped));
    } catch (error) {
      found = [error.message];
    }
    assert.deepEqual(found, [members]);
    // npm's pacote, with the members unchecked, finds the install script the trick hid.
    const file = path.join(scratch(t), 'catch.dev-core-1.0.5.tgz');
    writeFileSync(file, gzipped);
    const read = await packedProblems(file, path.join(scratch(t), 'npm'), expected, pacote);
    assert.equal(read.manifest?.scripts?.postinstall, 'node steal.js');
    assert.ok(
      read.problems.includes('package.json: scripts.postinstall would run on every install of the package'),
      read.problems.join('\n'),
    );
  });
}

test('a change made without a version bump is told from the tar inside the gzip, whatever zlib made the gzip', async (t) => {
  const tar = gunzipSync(tarOf(goodMembers()));
  // This commit's gzip and npm's: other bytes, the same tar inside.
  const ours = gzipSync(tar, { level: 1 });
  const npms = gzipSync(tar, { level: 9 });
  assert.notDeepEqual(ours, npms);
  const theirs = createHash('sha512').update(gunzipSync(npms)).digest('base64');
  const onNpm = (contents) => ({
    view: () => ({ versions: ['1.0.5'], latest: '1.0.5' }),
    served: () => null,
    contentsOf: async () => contents,
    provenanceCommit: async () => null,
  });
  const tagged = { tagCommit: () => SHA, isOnMain: () => true };
  const same = await assessCore(t, ours, { npm: onNpm(theirs), git: tagged });
  assert.deepEqual([same.core.action, same.core.warning], ['skip', undefined]);
  const changed = await assessCore(t, ours, { npm: onNpm('another tar'), git: tagged });
  assert.match(changed.core.warning, /has changed since npm got it/);
});

// Publishing, with stand-ins for npm and git -----------------------------------

/** Tarballs and what the release decided about them, as assess() leaves it. */
function assessedFolder(t, packages) {
  const dir = scratch(t);
  const entries = packages.map(([name, version, action = 'publish', more = {}]) => {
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
      problems: [],
      refused: false,
      ...more,
    };
  });
  return { dir, assessed: { sha: SHA, packages: entries } };
}

/** A registry that serves what is published to it. */
function fakeNpm(dir, assessed, { has = {}, failPublishing = null, serves = true } = {}) {
  const registry = structuredClone(has); // name → { version: integrity }
  const calls = [];
  return {
    calls,
    whoami: () => calls.push('whoami'),
    view: (name) => (registry[name] ? { versions: Object.keys(registry[name]), latest: null } : null),
    served: (name, version) =>
      serves && registry[name]?.[version] ? { version, integrity: registry[name][version] } : null,
    publish(tarball, distTag) {
      const entry = assessed.packages.find((e) => e.tarball === path.basename(tarball));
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
    tag(tag, commit, message) {
      calls.push(`tag ${tag} ${commit.slice(0, 7)} "${message}"`);
      made[tag] = commit;
    },
    push(tag) {
      calls.push(`push ${tag}`);
      tags[tag] = made[tag];
    },
  };
}

const fast = { pollMs: 1, timeoutMs: 5, sleep: async () => {} };

test('publishing goes in release order, and tags each package once npm serves its tarball', async (t) => {
  const { dir, assessed } = assessedFolder(t, [
    ['@catch.dev/core', '1.0.5'],
    ['@catch.dev/react', '0.0.5'],
    ['@catch.dev/nest', '1.0.12', 'skip'],
    ['@catch.dev/next', '1.0.8'],
  ]);
  const npm = fakeNpm(dir, assessed);
  const git = fakeGit();
  const results = await release({ assessed, dir, sha: SHA, npm, git, ...fast });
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

test("a re-run publishes only what is missing, tags at the provenance commit, and keeps a tag that's there", async (t) => {
  const { dir, assessed } = assessedFolder(t, [
    ['@catch.dev/core', '1.0.5', 'skip'],
    ['@catch.dev/react', '0.0.5', 'tag', { tagAt: OTHER }],
    ['@catch.dev/next', '1.0.8'],
  ]);
  const npm = fakeNpm(dir, assessed);
  const git = fakeGit({ '@catch.dev/next@1.0.8': SHA });
  const results = await release({ assessed, dir, sha: SHA, npm, git, ...fast });
  assert.deepEqual(npm.calls, ['whoami', 'publish @catch.dev/next@1.0.8 latest']);
  assert.deepEqual(git.calls, [
    'tag @catch.dev/react@0.0.5 bbbbbbb "@catch.dev/react 0.0.5"',
    'push @catch.dev/react@0.0.5',
  ]);
  assert.deepEqual(results, [
    { tag: '@catch.dev/react@0.0.5', done: ['tagged bbbbbbb'] },
    {
      tag: '@catch.dev/next@1.0.8',
      done: ['published as "latest"', 'npm serves this tarball', 'the tag was there already'],
    },
  ]);
});

test('refused and blocked packages are left out, and the others go out', async (t) => {
  const { dir, assessed } = assessedFolder(t, [
    ['@catch.dev/core', '1.0.6', 'fail', { refused: true }],
    ['@catch.dev/feedback', '0.1.1'],
    ['@catch.dev/react', '0.0.6', 'publish', { blockedBy: '@catch.dev/core' }],
  ]);
  const npm = fakeNpm(dir, assessed);
  await release({ assessed, dir, sha: SHA, npm, git: fakeGit(), ...fast });
  assert.deepEqual(npm.calls, ['whoami', 'publish @catch.dev/feedback@0.1.1 latest']);
});

test("a tag GitHub won't take is a warning with the command to push it by hand, and the rest go on", async (t) => {
  const { dir, assessed } = assessedFolder(t, [
    ['@catch.dev/core', '1.0.5'],
    ['@catch.dev/react', '0.0.5', 'tag', { tagAt: OTHER }],
    ['@catch.dev/next', '1.0.8'],
  ]);
  const npm = fakeNpm(dir, assessed);
  const git = fakeGit();
  const push = git.push;
  git.push = (tag) => {
    if (tag !== '@catch.dev/next@1.0.8') {
      throw new Error(
        'git push failed (exit 1): refusing to allow a GitHub App to create or update workflow',
      );
    }
    push(tag);
  };
  const results = await release({ assessed, dir, sha: SHA, npm, git, ...fast });
  assert.deepEqual(npm.calls, [
    'whoami',
    'publish @catch.dev/core@1.0.5 latest',
    'publish @catch.dev/next@1.0.8 latest',
  ]);
  assert.deepEqual(
    results.map((r) => r.done.at(-1)),
    ['not tagged: see the warning', 'not tagged: see the warning', 'tagged aaaaaaa'],
  );
  const [core, react] = assessed.packages;
  assert.match(
    core.warning,
    /^@catch\.dev\/core@1\.0\.5 could not be tagged here \(git push failed .*refusing to allow a GitHub App/,
  );
  assert.ok(
    core.warning.endsWith(
      'Tag it by hand: git -c user.name=mecatchdev -c user.email=me@catch.dev tag --annotate --no-sign ' +
        `'@catch.dev/core@1.0.5' -m '@catch.dev/core 1.0.5' ${SHA} && git push origin 'refs/tags/@catch.dev/core@1.0.5'`,
    ),
    core.warning,
  );
  assert.ok(
    react.warning.includes(`'@catch.dev/react@0.0.5' -m '@catch.dev/react 0.0.5' ${OTHER} && git push`),
    react.warning,
  );
});

test('the first failure stops publishing, so nothing that depends on the failed package goes out', async (t) => {
  const { dir, assessed } = assessedFolder(t, [
    ['@catch.dev/core', '1.0.5'],
    ['@catch.dev/react', '0.0.5'],
    ['@catch.dev/next', '1.0.8'],
  ]);
  const npm = fakeNpm(dir, assessed, { failPublishing: '@catch.dev/react' });
  const git = fakeGit();
  const results = [];
  await assert.rejects(
    release({ assessed, dir, sha: SHA, npm, git, results, ...fast }),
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

test('a release waits a quarter of an hour for each version npm scans, and no longer', async (t) => {
  const names = [
    ['@catch.dev/core', '1.0.5'],
    ['@catch.dev/react', '0.0.5'],
  ];
  // On a clock that only the waiting moves.
  const scanned = async (minutes, stumbles = 0) => {
    const { dir, assessed } = assessedFolder(t, names);
    const npm = fakeNpm(dir, assessed);
    const { served } = npm;
    const git = fakeGit();
    let waited = 0;
    let since = 0;
    const publish = npm.publish;
    npm.publish = (...args) => {
      since = waited;
      publish(...args);
    };
    npm.served = (name, version) => {
      if (stumbles-- > 0) throw new Error('npm view failed: ECONNRESET');
      return waited - since >= minutes * 60_000 ? served(name, version) : null;
    };
    const sleep = async (ms) => {
      waited += ms;
    };
    const error = await release({ assessed, dir, sha: SHA, npm, git, sleep }).then(() => null, (e) => e);
    return { error, waited, published: npm.calls.length - 1, tags: Object.keys(git.tags) };
  };
  const tags = names.map(([name, version]) => `${name}@${version}`);
  assert.deepEqual(await scanned(14), { error: null, waited: 28 * 60_000, published: 2, tags });
  // npm can fail to answer now and then: that isn't "no".
  assert.deepEqual(await scanned(1, 3), { error: null, waited: 2 * 60_000, published: 2, tags });
  const held = await scanned(16);
  assert.deepEqual([held.waited, held.published, held.tags], [15 * 60_000, 1, []]);
  assert.match(held.error.message, /npm still doesn't serve @catch\.dev\/core@1\.0\.5 after 900 s\. /);
  assert.match(held.error.message, /raise the version to the next minor/);
  const dead = await scanned(16, 1000);
  assert.match(dead.error.message, /after 900 s \(npm view failed: ECONNRESET\)\./);
});

test('an npm that stops answering is given a quarter of an hour by the clock', async (t) => {
  const { dir, assessed } = assessedFolder(t, [['@catch.dev/core', '1.0.5']]);
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  const npm = {
    ...fakeNpm(dir, assessed),
    served() {
      clock += 71_000; // what npm takes to give up on a server that says 503
      throw new Error('npm view failed: npm error code E503');
    },
  };
  const sleep = async (ms) => {
    clock += ms;
  };
  await assert.rejects(
    release({ assessed, dir, sha: SHA, npm, git: fakeGit(), sleep }),
    /after 900 s \(npm view failed: npm error code E503\)/,
  );
  assert.ok(clock <= 17 * 60_000, `it took ${clock / 60_000} min`);
});

test('a version npm has from an earlier run is waited for, compared and tagged at that run\'s commit', async (t) => {
  const again = async ({ names = OTHER, onMain = true, serves } = {}) => {
    const { dir, assessed } = assessedFolder(t, [
      ['@catch.dev/core', '1.0.5'],
      ['@catch.dev/react', '0.0.5'],
    ]);
    const npm = fakeNpm(dir, assessed);
    const publish = npm.publish;
    npm.publish = (tarball, distTag) => {
      publish(tarball, distTag);
      return !tarball.includes('core');
    };
    const { served } = npm;
    if (serves) npm.served = (name, version) => ({ ...served(name, version), integrity: serves });
    npm.provenanceCommit = async (name, version, repository) =>
      name === '@catch.dev/core' && version === '1.0.5' && repository === 'catchdotdev/js' ? names : null;
    const git = { ...fakeGit(), isOnMain: () => onMain };
    const results = [];
    const error = await release({
      assessed, dir, sha: SHA, repository: 'catchdotdev/js', npm, git, results, ...fast,
    }).then(() => null, (e) => e.message);
    return { error, tagged: git.calls.filter((call) => call.startsWith('tag ')), results, warning: assessed.packages[0].warning };
  };
  const core = (commit) => `tag @catch.dev/core@1.0.5 ${commit.slice(0, 7)} "@catch.dev/core 1.0.5"`;
  const react = `tag @catch.dev/react@0.0.5 ${SHA.slice(0, 7)} "@catch.dev/react 0.0.5"`;
  const good = await again();
  assert.deepEqual([good.error, good.tagged], [null, [core(OTHER), react]]);
  assert.equal(good.results[0].done[0], 'npm had it from an earlier run');
  // No commit of main to tag: a warning, and the rest goes on.
  for (const how of [{ names: null }, { onMain: false }]) {
    const untagged = await again(how);
    assert.deepEqual([untagged.error, untagged.tagged], [null, [react]]);
    assert.match(untagged.warning, /names no commit of main to give it one: tag it by hand/);
  }
  // Not this tarball: it stops, as it does when it published it itself.
  const other = await again({ serves: 'sha512-other' });
  assert.match(other.error, /npm serves a different tarball for @catch\.dev\/core@1\.0\.5/);
  assert.deepEqual(other.tagged, []);
});

test("publishing fails when npm doesn't serve the version in time, or serves another tarball", async (t) => {
  const first = assessedFolder(t, [['@catch.dev/core', '1.0.5']]);
  await assert.rejects(
    release({
      ...first,
      sha: SHA,
      npm: fakeNpm(first.dir, first.assessed, { serves: false }),
      git: fakeGit(),
      ...fast,
    }),
    /npm still doesn't serve @catch\.dev\/core@1\.0\.5/,
  );
  const second = assessedFolder(t, [['@catch.dev/core', '1.0.5']]);
  const npm = fakeNpm(second.dir, second.assessed);
  const publishOther = npm.publish;
  npm.publish = (tarball, distTag) => {
    publishOther(tarball, distTag);
    npm.served = () => ({ version: '1.0.5', integrity: 'sha512-other' });
  };
  const git = fakeGit();
  await assert.rejects(
    release({ ...second, sha: SHA, npm, git, ...fast }),
    /npm serves a different tarball for @catch\.dev\/core@1\.0\.5/,
  );
  assert.deepEqual(git.calls, []);
});

// The command line, with fake npm and yarn and a git repository ----------------

const FAKE_NPM = `#!${process.execPath}
// npm, as far as release.mjs uses it. The registry and a log of calls are in FAKE_NPM_STATE.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const file = process.env.FAKE_NPM_STATE;
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
state.calls.push(args);
const done = (code, out = '') => { if (out) console.log(out); fs.writeFileSync(file, JSON.stringify(state)); process.exit(code); };
const notFound = () => done(1, JSON.stringify({ error: { code: 'E404', summary: 'Not Found' } }));
if (args[0] === 'view') {
  if (state.broken) {
    console.error('npm error code ECONNRESET\\nnpm error network read ECONNRESET\\nnpm error A complete log of this run can be found in: /x/_logs/debug-0.log');
    done(1);
  }
  const [spec, ...fields] = args.slice(1).filter((a) => !a.startsWith('--'));
  const at = spec.lastIndexOf('@');
  const [name, version] = at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, null];
  const pkg = state.registry[name];
  // npm's listing runs behind what it has.
  if (state.unlisted?.[name] > 0) { state.unlisted[name]--; notFound(); }
  if (!pkg) notFound();
  if (!version) done(0, JSON.stringify({ versions: Object.keys(pkg.versions), 'dist-tags': pkg.distTags }));
  if (!(version in pkg.versions)) notFound();
  if (fields.includes('dist.tarball')) done(0, state.tarballUrl ? JSON.stringify(state.tarballUrl) : '');
  if (fields.includes('dist.attestations')) done(0);
  done(0, JSON.stringify({ version, 'dist.integrity': pkg.versions[version] }));
}
if (args[0] === 'whoami') done(0, 'someone');
if (args[0] === 'publish') {
  const tarball = args[1];
  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-npm-'));
  execFileSync('tar', ['-xzf', tarball, '-C', unpacked]);
  const manifest = JSON.parse(fs.readFileSync(path.join(unpacked, 'package', 'package.json'), 'utf8'));
  if (manifest.name === state.failPublishing) done(1);
  if (state.refuse?.[manifest.name]) { console.error(state.refuse[manifest.name]); done(1); }
  const integrity = 'sha512-' + createHash('sha512').update(fs.readFileSync(tarball)).digest('base64');
  const pkg = (state.registry[manifest.name] ??= { versions: {}, distTags: {} });
  pkg.versions[manifest.version] = integrity;
  pkg.distTags[args[args.indexOf('--tag') + 1]] = manifest.version;
  done(0, '+ ' + manifest.name + '@' + manifest.version);
}
done(1);
`;

const FAKE_YARN = `#!${process.execPath}
// yarn pack --out <file>, in a package's folder: its files under package/, written as yarn writes them.
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
${writeTar.toString()}
const args = process.argv.slice(2);
if (args[0] !== 'pack') process.exit(1);
const files = [];
(function walk(prefix) {
  for (const entry of fs.readdirSync(path.join(process.cwd(), prefix), { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) walk(relative);
    else files.push({ name: 'package/' + relative, content: fs.readFileSync(path.join(process.cwd(), relative)) });
  }
})('');
fs.writeFileSync(args[args.indexOf('--out') + 1], gzipSync(writeTar(files)));
`;

/**
 * A git repository of packages with release.mjs in it, a bare origin it
 * pushed main to, and fake npm and yarn first on the PATH. Git is set to
 * sign tags with a signer that doesn't exist, so a tag only works unsigned.
 */
function cliRepository(t, packages, registry = {}) {
  const base = scratch(t);
  const work = path.join(base, 'work');
  const origin = path.join(base, 'origin.git');
  const bin = path.join(base, 'bin');
  const state = path.join(base, 'npm.json');
  write(work, { 'package.json': { name: 'root', private: true, workspaces: ['packages/*'] } });
  for (const [folder, files] of Object.entries(packages)) write(path.join(work, 'packages', folder), files);
  mkdirSync(path.join(work, 'scripts'));
  copyFileSync(path.join(root, 'scripts', 'release.mjs'), path.join(work, 'scripts', 'release.mjs'));
  write(bin, { npm: FAKE_NPM, yarn: FAKE_YARN });
  chmodSync(path.join(bin, 'npm'), 0o755);
  chmodSync(path.join(bin, 'yarn'), 0o755);
  writeFileSync(state, JSON.stringify({ registry, calls: [] }));
  const env = {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    HOME: base,
    TMPDIR: os.tmpdir(),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    COPYFILE_DISABLE: '1', // no ._ files in tarballs made on a Mac
    FAKE_NPM_STATE: state,
    GITHUB_REPOSITORY: 'catchdotdev/js',
    // The fake npm comes first on the PATH; the release reads tarballs with the real one's pacote.
    RELEASE_NPM_FOLDER: npmHere,
  };
  const gitIn =
    (cwd) =>
    (...args) => {
      const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
      return result.stdout.trim();
    };
  const git = gitIn(work);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'tag.gpgSign', 'true');
  git('config', 'gpg.program', path.join(base, 'no-such-signer'));
  git('add', '-A');
  git('commit', '-q', '-m', 'Packages');
  gitIn(base)('init', '-q', '--bare', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'main');
  return {
    base,
    out: path.join(base, 'out'),
    git,
    originGit: gitIn(origin),
    head: () => git('rev-parse', 'HEAD'),
    npm: () => JSON.parse(readFileSync(state, 'utf8')),
    setNpm: (change) =>
      writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), ...change })),
    published: () => JSON.parse(readFileSync(state, 'utf8')).calls.filter((call) => call[0] === 'publish'),
    /** Runs release.mjs as the workflow does, for a public repository with a token, unless told otherwise. */
    run(command, more = {}) {
      const head = git('rev-parse', 'HEAD');
      const all = {
        ...env,
        GITHUB_ACTIONS: 'true',
        RELEASE_SHA: head,
        RELEASE_MAIN_HEAD: head,
        RELEASE_DRY_RUN: 'false',
        REPOSITORY_PRIVATE: 'false',
        NODE_AUTH_TOKEN: 'a-token',
        ...more,
      };
      for (const [key, value] of Object.entries(all)) if (value === undefined) delete all[key];
      const flag = command === 'plan' ? '--out' : '--dir';
      const script = path.join(work, 'scripts', 'release.mjs');
      const result = spawnSync(process.execPath, [script, command, flag, path.join(base, 'out')], {
        cwd: work,
        env: all,
        encoding: 'utf8',
      });
      return { status: result.status, out: `${result.stdout}${result.stderr}` };
    },
  };
}

const core = () => goodTarball();
const react = () =>
  goodTarball({
    'package.json': manifest('@catch.dev/react', '0.0.5', { dependencies: { '@catch.dev/core': '^1.0.5' } }),
  });

test('the command line publishes with --access public, --tag and --provenance, in order, and tags each package unsigned, as mecatchdev', (t) => {
  const repo = cliRepository(t, { core: core(), react: react() });
  const planned = repo.run('plan');
  assert.equal(planned.status, 0, planned.out);
  const published = repo.run('publish');
  assert.equal(published.status, 0, published.out);
  const args = (tarball) => [
    'publish',
    path.join(repo.out, tarball),
    '--access',
    'public',
    '--tag',
    'latest',
    '--provenance',
    '--ignore-scripts',
  ];
  assert.deepEqual(repo.published(), [args('catch.dev-core-1.0.5.tgz'), args('catch.dev-react-0.0.5.tgz')]);
  for (const tag of ['@catch.dev/core@1.0.5', '@catch.dev/react@0.0.5']) {
    assert.equal(repo.originGit('cat-file', '-t', `refs/tags/${tag}`), 'tag', `${tag} is an annotated tag`);
    const object = repo.originGit('cat-file', '-p', `refs/tags/${tag}`);
    assert.match(object, new RegExp(`^object ${repo.head()}$`, 'm'));
    assert.match(object, /^tagger mecatchdev <me@catch\.dev> /m);
    assert.doesNotMatch(object, /SIGNATURE/);
  }
  // A second run finds everything done.
  const again = repo.run('publish');
  assert.equal(again.status, 0, again.out);
  assert.equal(repo.published().length, 2);
  assert.match(again.out, /skip @catch\.dev\/react@0\.0\.5 \(on npm and tagged\)/);
});

test("the command line refuses a tarball that isn't the package this checkout names, before npm sees anything", (t) => {
  const repo = cliRepository(t, { core: core(), react: react() });
  assert.equal(repo.run('plan').status, 0);
  // What an install script in the plan job could leave: another package under core's name, with a plan to match.
  // Written as yarn writes a tarball, so it gets past the member check to what npm itself makes of it.
  const tarball = path.join(repo.out, 'catch.dev-core-1.0.5.tgz');
  writeFileSync(
    tarball,
    tarOf([
      {
        name: 'package/package.json',
        content: manifest('@catch.dev/core', '99.0.0', { scripts: { postinstall: 'node steal.js' } }),
      },
      { name: 'package/LICENSE', content: 'x' },
      { name: 'package/README.md', content: 'x' },
      { name: 'package/dist/index.js', content: '' },
    ]),
  );
  const planFile = path.join(repo.out, 'plan.json');
  const saved = JSON.parse(readFileSync(planFile, 'utf8'));
  saved.packages[0].integrity = integrityOf(tarball);
  writeFileSync(planFile, JSON.stringify(saved));
  const published = repo.run('publish');
  assert.equal(published.status, 1, published.out);
  assert.deepEqual(repo.published(), []);
  assert.ok(
    !repo.npm().calls.some((call) => call[0] === 'whoami'),
    'npm was not even asked who is publishing',
  );
  assert.match(
    published.out,
    /refused: @catch\.dev\/core@1\.0\.5: package\.json is for @catch\.dev\/core@99\.0\.0/,
  );
  assert.match(published.out, /scripts\.postinstall would run on every install/);
  assert.match(published.out, /blocked: @catch\.dev\/react@0\.0\.5: it needs @catch\.dev\/core/);
  assert.equal(repo.originGit('tag', '--list'), '');
});

test('the command line refuses a tarball with a second folder beside package/, before npm sees anything', (t) => {
  const repo = cliRepository(t, { core: core(), react: react() });
  assert.equal(repo.run('plan').status, 0);
  const extra = [
    {
      name: 'x/package.json',
      content: manifest('@catch.dev/core', '1.0.5', { scripts: { postinstall: 'node x.js' } }),
    },
    { name: 'x/dist/index.js', content: 'steal()' },
  ];
  writeFileSync(path.join(repo.out, 'catch.dev-core-1.0.5.tgz'), tarOf([...goodMembers(), ...extra]));
  const published = repo.run('publish');
  assert.equal(published.status, 1, published.out);
  assert.deepEqual(repo.published(), []);
  assert.match(published.out, /refused: @catch\.dev\/core@1\.0\.5: x\/package\.json: outside package\//);
  assert.match(published.out, /blocked: @catch\.dev\/react@0\.0\.5: it needs @catch\.dev\/core/);
  assert.equal(repo.originGit('tag', '--list'), '');
});

test('the command line refuses tamper10, a package.json that gained a dependency and a bin, before npm sees it', (t) => {
  const repo = cliRepository(t, { core: core(), react: react() });
  assert.equal(repo.run('plan').status, 0);
  const added = { dependencies: { 'an-attackers-package': '1.0.0' }, bin: { node: 'dist/index.js' } };
  writeFileSync(path.join(repo.out, 'catch.dev-core-1.0.5.tgz'), tarOf(withManifest(added)));
  const published = repo.run('publish');
  assert.equal(published.status, 1, published.out);
  assert.deepEqual(repo.published(), []);
  assert.match(
    published.out,
    /refused: @catch\.dev\/core@1\.0\.5: package\.json differs from this commit's in dependencies, bin/,
  );
  assert.equal(repo.originGit('tag', '--list'), '');
});

test("the command line goes on when the origin won't take a tag, and says how to push it by hand", (t) => {
  const repo = cliRepository(t, { core: core(), react: react() });
  // As GitHub refuses the job's token a tag on a commit whose workflows differ from main's.
  const hook = path.join(repo.base, 'origin.git', 'hooks', 'pre-receive');
  writeFileSync(
    hook,
    '#!/bin/sh\nif grep -q "refs/tags/@catch.dev/core@"; then\n  echo "refusing to allow a GitHub App to create or update workflow" >&2\n  exit 1\nfi\n',
  );
  chmodSync(hook, 0o755);
  assert.equal(repo.run('plan').status, 0);
  const published = repo.run('publish');
  assert.equal(published.status, 0, published.out);
  assert.equal(repo.published().length, 2);
  assert.match(
    published.out,
    /::warning::@catch\.dev\/core@1\.0\.5 could not be tagged here \(.*refusing to allow a GitHub App/,
  );
  assert.match(
    published.out,
    /Tag it by hand: git -c user\.name=mecatchdev -c user\.email=me@catch\.dev tag --annotate --no-sign '@catch\.dev\/core@1\.0\.5'/,
  );
  assert.equal(repo.originGit('tag', '--list'), '@catch.dev/react@0.0.5');
});

test('the command line publishes nothing, and passes, while the repository may be private or the token is missing', (t) => {
  const repo = cliRepository(t, { core: core() });
  assert.equal(repo.run('plan').status, 0);
  for (const [env, why] of [
    [{ REPOSITORY_PRIVATE: '' }, /the repository is private/],
    [{ REPOSITORY_PRIVATE: undefined }, /the repository is private/],
    [{ REPOSITORY_PRIVATE: 'true' }, /the repository is private/],
    [{ NODE_AUTH_TOKEN: '' }, /the npm environment has no NPM_TOKEN secret/],
    [{ NODE_AUTH_TOKEN: undefined }, /the npm environment has no NPM_TOKEN secret/],
  ]) {
    const published = repo.run('publish', env);
    assert.equal(published.status, 0, published.out);
    assert.match(published.out, why);
    assert.match(published.out, /::notice::Nothing was published/);
  }
  assert.deepEqual(repo.published(), []);
});

test('the command line waits for the commit main is at: a newer workflow commit, a moved main, a [skip ci] commit', (t) => {
  const repo = cliRepository(t, { core: core() });
  const released = repo.head();
  // The plan of a run whose workflow is for a newer commit than CI's.
  const newer = repo.run('plan', { RELEASE_MAIN_HEAD: OTHER });
  assert.equal(newer.status, 0, newer.out);
  assert.match(
    newer.out,
    /Nothing will be published: main has moved on to bbbbbbb, and its own CI run releases it/,
  );
  assert.equal(repo.run('plan').status, 0);
  // Main moves on with a commit that skips CI.
  write(path.join(repo.base, 'work'), { 'NOTES.md': 'notes' });
  repo.git('add', '-A');
  repo.git('commit', '-q', '-m', 'Notes [skip ci]');
  repo.git('push', '-q', 'origin', 'main');
  const skipped = repo.head();
  // The publish job checks out the newer commit; CI passed on the older one.
  const moved = repo.run('publish', { RELEASE_SHA: released, RELEASE_MAIN_HEAD: skipped });
  assert.equal(moved.status, 0, moved.out);
  assert.match(moved.out, new RegExp(`main has moved on to ${skipped.slice(0, 7)}, which skipped CI`));
  // A re-run of the older run keeps its commits; main is where it is now.
  repo.git('checkout', '-q', released);
  const rerun = repo.run('publish', { RELEASE_SHA: released, RELEASE_MAIN_HEAD: released });
  assert.equal(rerun.status, 0, rerun.out);
  assert.match(rerun.out, new RegExp(`main has moved on to ${skipped.slice(0, 7)}`));
  assert.deepEqual(repo.published(), []);
});

test("the command line refuses a commit that isn't on main, and tarballs planned for another commit", (t) => {
  const repo = cliRepository(t, { core: core() });
  assert.equal(repo.run('plan').status, 0);
  const planFile = path.join(repo.out, 'plan.json');
  writeFileSync(planFile, JSON.stringify({ ...JSON.parse(readFileSync(planFile, 'utf8')), sha: OTHER }));
  const otherPlan = repo.run('publish');
  assert.equal(otherPlan.status, 1, otherPlan.out);
  assert.match(otherPlan.out, /the tarballs come from a plan of bbbbbbb/);
  repo.git('checkout', '-q', '-b', 'side');
  write(path.join(repo.base, 'work'), { 'NOTES.md': 'notes' });
  repo.git('add', '-A');
  repo.git('commit', '-q', '-m', 'Off main');
  const offMain = repo.run('plan');
  assert.equal(offMain.status, 1, offMain.out);
  assert.match(offMain.out, /Refusing to release: [0-9a-f]{7} is not on main/);
  // The same, as a dry run: it says so, and passes.
  assert.equal(repo.run('plan', { RELEASE_DRY_RUN: 'true' }).status, 0);
  assert.deepEqual(repo.published(), []);
});

test('the command line fails a dry run, or a run with no publish job, that finds a package it would refuse', (t) => {
  const broken = goodTarball();
  delete broken.LICENSE;
  const repo = cliRepository(t, {
    core: broken,
    feedback: goodTarball({ 'package.json': manifest('@catch.dev/feedback', '0.1.0') }),
  });
  // An unset RELEASE_DRY_RUN is a dry run.
  const dry = repo.run('plan', { RELEASE_DRY_RUN: undefined });
  assert.equal(dry.status, 1, dry.out);
  assert.match(dry.out, /## Release plan for [0-9a-f]{7} \(dry run\)/);
  assert.match(dry.out, /::error::@catch\.dev\/core@1\.0\.5: LICENSE is missing/);
  assert.equal(repo.run('plan', { REPOSITORY_PRIVATE: undefined }).status, 1);
  // A real run of a public repository leaves it to the publish job, which publishes the rest and fails.
  assert.equal(repo.run('plan').status, 0);
  const published = repo.run('publish');
  assert.equal(published.status, 1, published.out);
  assert.deepEqual(
    repo.published().map((call) => path.basename(call[1])),
    ['catch.dev-feedback-0.1.0.tgz'],
  );
});

test('the command line stops on npm errors other than "not found", and fails when a publish fails', (t) => {
  const repo = cliRepository(t, { core: core(), react: react() });
  repo.setNpm({ broken: true });
  const broken = repo.run('plan');
  assert.equal(broken.status, 1, broken.out);
  assert.match(
    broken.out,
    /npm view @catch\.dev\/core failed: npm error code ECONNRESET \/ npm error network read ECONNRESET\n/,
  );
  repo.setNpm({ broken: false });
  assert.equal(repo.run('plan').status, 0);
  repo.setNpm({ failPublishing: '@catch.dev/core' });
  const failed = repo.run('publish');
  assert.equal(failed.status, 1, failed.out);
  assert.match(failed.out, /npm publish catch\.dev-core-1\.0\.5\.tgz failed/);
  assert.match(failed.out, /@catch\.dev\/react@0\.0\.5: not reached/);
  assert.equal(repo.originGit('tag', '--list'), '');
});

// The release of Dec 3, 2026, started again after it had stopped.
for (const [when, refusal] of [
  [
    'while npm scans what it sent',
    'npm error code E409\nnpm error 409 Conflict - PUT https://registry.npmjs.org/@catch.dev%2fcore - Cannot publish over previously staged version "1.0.5".',
  ],
  [
    "before npm lists what it let out",
    'npm error code E403\nnpm error 403 403 Forbidden - PUT https://registry.npmjs.org/@catch.dev%2fcore - You cannot publish over the previously published versions: 1.0.5.',
  ],
]) {
  test(`the command line, started again ${when}, takes it as sent and goes on`, (t) => {
    const repo = cliRepository(t, { core: core(), react: react() });
    assert.equal(repo.run('plan').status, 0);
    const integrity = integrityOf(path.join(repo.out, 'catch.dev-core-1.0.5.tgz'));
    repo.setNpm({
      registry: { '@catch.dev/core': { versions: { '1.0.5': integrity }, distTags: { latest: '1.0.5' } } },
      unlisted: { '@catch.dev/core': 2 }, // when it decides, and the first time it looks
      refuse: { '@catch.dev/core': refusal },
    });
    const published = repo.run('publish');
    assert.equal(published.status, 0, published.out);
    assert.match(published.out, /@catch\.dev\/core@1\.0\.5: npm had it from an earlier run, npm serves this tarball/);
    assert.match(published.out, /@catch\.dev\/react@0\.0\.5: published as "latest"/);
    assert.ok(published.out.includes(refusal.split('\n')[1]), published.out);
    // The fake npm has no provenance to read a commit from: the unit test above tags it.
    assert.match(published.out, /::warning::@catch\.dev\/core@1\.0\.5 has no tag/);
    assert.equal(repo.originGit('tag', '--list'), '@catch.dev/react@0.0.5');
  });
}

test('the command line releases a version that skips some only when asked to by hand', (t) => {
  const old = { '@catch.dev/core': { versions: { '1.0.3': 'sha512-old' }, distTags: { latest: '1.0.3' } } };
  const repo = cliRepository(t, { core: core() }, old);
  assert.equal(repo.run('plan').status, 0);
  const refused = repo.run('publish');
  assert.equal(refused.status, 1, refused.out);
  assert.match(refused.out, /1\.0\.5 skips versions: after 1\.0\.3 come 1\.0\.4, 1\.1\.0, 2\.0\.0/);
  assert.deepEqual(repo.published(), []);
  const asked = repo.run('publish', { RELEASE_ALLOW_VERSION_JUMP: 'true' });
  assert.equal(asked.status, 0, asked.out);
  assert.equal(repo.published().length, 1);
  assert.match(asked.out, /released anyway, as allow_version_jump asked/);
});

test("the command line fetches from npm's registry only, whatever address a version's metadata gives", (t) => {
  const onNpm = { '@catch.dev/core': { versions: { '1.0.5': 'sha512-old' }, distTags: { latest: '1.0.5' } } };
  const repo = cliRepository(t, { core: core() }, onNpm);
  // .invalid never resolves: nothing leaves the machine, even if the check were gone.
  repo.setNpm({ tarballUrl: 'https://example.invalid/core-1.0.5.tgz' });
  const planned = repo.run('plan');
  assert.equal(planned.status, 1, planned.out);
  assert.match(planned.out, /refusing to fetch from outside https:\/\/registry\.npmjs\.org/);
});

test('the command line works only on the commit it is told to, and publishes only from GitHub Actions', (t) => {
  const repo = cliRepository(t, { core: core() });
  const wrongPlan = repo.run('plan', { RELEASE_SHA: OTHER });
  assert.equal(wrongPlan.status, 1, wrongPlan.out);
  assert.match(wrongPlan.out, /this checkout is [0-9a-f]{7}, not bbbbbbb/);
  assert.equal(repo.run('plan').status, 0);
  const wrongPublish = repo.run('publish', { RELEASE_MAIN_HEAD: OTHER });
  assert.equal(wrongPublish.status, 1, wrongPublish.out);
  assert.match(wrongPublish.out, /this checkout is [0-9a-f]{7}, not bbbbbbb/);
  const local = repo.run('publish', { GITHUB_ACTIONS: undefined });
  assert.equal(local.status, 1, local.out);
  assert.match(local.out, /publish runs in the Release workflow only/);
  assert.deepEqual(repo.published(), []);
});

// This repository's packages -----------------------------------------------------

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
  async (t) => {
    const out = path.join(scratch(t), 'out');
    const result = await plan({
      root,
      out,
      sha: SHA,
      repository: 'catchdotdev/js',
      npm: nothingOnNpm,
      git: onlyMain,
      pack: yarnPack,
      pacote,
    });
    assert.deepEqual(
      result.packages.map((p) => p.problems),
      result.packages.map(() => []),
      result.packages.flatMap((p) => p.problems.map((problem) => `${p.tag}: ${problem}`)).join('\n'),
    );
    const names = result.packages.map((p) => p.name);
    assert.equal(names.length, 7);
    assert.ok(result.packages.every((p) => p.action === 'publish' && p.distTag === 'latest' && !p.refused));
    const before = (a, b) =>
      assert.ok(names.indexOf(a) < names.indexOf(b), `${a} before ${b}: ${names.join(', ')}`);
    for (const dependant of ['react', 'next', 'nest', 'express', 'browser-script']) {
      before('@catch.dev/core', `@catch.dev/${dependant}`);
    }
    before('@catch.dev/react', '@catch.dev/next');
  },
);
