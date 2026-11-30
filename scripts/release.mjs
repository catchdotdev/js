// Releases the packages in this repository: every one whose version is not on
// npm yet. The Release workflow (.github/workflows/release.yml) runs it once CI
// has passed on main. README.md ("Releasing") says how it is used.
//
//   node scripts/release.mjs plan --out <dir>
//     After `yarn build`. Decides what to publish, packs every publishable
//     package with `yarn pack` into <dir>, checks each tarball, and writes
//     <dir>/plan.json. Needs no credentials.
//
//   node scripts/release.mjs publish --dir <dir>
//     Publishes what <dir>/plan.json lists, dependencies first, waits until
//     npm serves each version, and tags the commit <name>@<version>. Needs
//     NODE_AUTH_TOKEN, and a git remote it can push tags to.
//
// The rules are the exported functions; release.test.mjs tests them.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Who the release tags say made them. Never a person: this repository is public. */
export const TAGGER = { name: 'mecatchdev', email: 'me@catch.dev' };

const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'];
/** The fields that decide what an app installs with a package. */
const RUNTIME_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies'];

// Versions -------------------------------------------------------------------

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (!match) throw new Error(`"${version}" is not a version`);
  return { release: match.slice(1, 4).map(Number), pre: match[4] ? match[4].split('.') : [] };
}

/** Semver precedence: below zero when a comes first, zero when equal, above zero when b does. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (x.release[i] !== y.release[i]) return x.release[i] - y.release[i];
  }
  // A prerelease comes before its release: 1.1.0-beta.0 < 1.1.0.
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === q) continue;
    const [pNumber, qNumber] = [/^\d+$/.test(p), /^\d+$/.test(q)];
    if (pNumber && qNumber) return Number(p) - Number(q);
    if (pNumber !== qNumber) return pNumber ? -1 : 1; // numbers before words
    return p < q ? -1 : 1;
  }
  return x.pre.length - y.pre.length;
}

const isPrerelease = (version) => parseVersion(version).pre.length > 0;
const newestOf = (versions) =>
  versions.reduce((newest, v) => (newest === null || compareVersions(v, newest) > 0 ? v : newest), null);
const short = (sha) => String(sha).slice(0, 7);

// The decision ---------------------------------------------------------------

/**
 * What the release does with one package, from what npm and git say about it:
 *   versions      every version npm has ([] when npm has never had the package)
 *   latest        npm's `latest` dist-tag
 *   integrity     this commit's tarball (sha512, as npm writes it)
 *   npmIntegrity  the tarball npm serves for this version, when it has one
 *   tagCommit     the commit the tag <name>@<version> marks, or null
 *   sha           the commit being released
 * Returns { action, reason, distTag?, warning? }. The actions:
 *   publish  npm doesn't have this version: publish it, then tag it
 *   tag      npm has it, untagged, and serves exactly this commit's tarball
 *   skip     nothing to do here
 *   fail     the release stops
 */
export function decide({ name, version, versions, latest, integrity, npmIntegrity, tagCommit, sha }) {
  const tag = `${name}@${version}`;
  if (versions.includes(version)) {
    if (tagCommit) return { action: 'skip', reason: 'on npm and tagged' };
    if (npmIntegrity && npmIntegrity === integrity) {
      return { action: 'tag', reason: 'on npm, not tagged yet' };
    }
    return {
      action: 'skip',
      reason: 'on npm, not tagged',
      warning:
        `${tag} is on npm without its tag, and npm's tarball is not the one this commit makes. ` +
        'Tag the commit it was published from by hand.',
    };
  }
  const newest = newestOf(versions);
  if (newest && compareVersions(version, newest) <= 0) {
    return {
      action: 'fail',
      reason: `${version} is lower than ${newest}, the newest on npm. Raise it above ${newest}.`,
    };
  }
  if (tagCommit && tagCommit !== sha) {
    return {
      action: 'fail',
      reason: `the tag ${tag} already marks ${short(tagCommit)}, and npm doesn't have ${version}. Delete the tag, or raise the version.`,
    };
  }
  const distTag = isPrerelease(version) ? 'next' : 'latest';
  // `latest` only ever moves up. The rule above already sees to it (latest is
  // one of npm's versions); this says so on its own.
  if (distTag === 'latest' && latest && compareVersions(version, latest) <= 0) {
    return { action: 'fail', reason: `${version} would move latest down from ${latest}.` };
  }
  return { action: 'publish', distTag, reason: newest ? `npm has up to ${newest}` : 'not on npm yet' };
}

/**
 * Whether the release may publish, from where it runs. Refusals fail the run;
 * reasons to wait leave it green and publish nothing.
 */
export function gate({ todo, dryRun, onMain, sha, mainHead, tokenSet, repoPrivate }) {
  const refusals = [];
  const waits = [];
  if (dryRun) waits.push('this is a dry run');
  if (!onMain) {
    if (dryRun) waits.push(`${short(sha)} is not on main, and a real run would refuse it`);
    else refusals.push(`${short(sha)} is not on main`);
  }
  if (mainHead && mainHead !== sha) {
    waits.push(`main has moved on to ${short(mainHead)}, and its own CI run releases it`);
  }
  if (!tokenSet) waits.push('the NPM_TOKEN secret is not set');
  if (repoPrivate) {
    waits.push('the repository is private, and npm takes provenance only from public repositories');
  }
  return { publish: todo > 0 && !refusals.length && !waits.length, refusals, waits };
}

// The packages ---------------------------------------------------------------

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** The workspaces the root package.json names, as [{ dir, manifest }]. */
export function readWorkspaces(root) {
  const { workspaces = [] } = readJson(path.join(root, 'package.json'));
  const patterns = Array.isArray(workspaces) ? workspaces : (workspaces.packages ?? []);
  return patterns.flatMap((pattern) => {
    let dirs = [pattern];
    if (pattern.endsWith('/*')) {
      const parent = pattern.slice(0, -2);
      dirs = readdirSync(path.join(root, parent), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.posix.join(parent, entry.name))
        .sort();
    } else if (pattern.includes('*')) {
      throw new Error(`can't read the workspace pattern "${pattern}"`);
    }
    return dirs
      .filter((dir) => existsSync(path.join(root, dir, 'package.json')))
      .map((dir) => ({ dir, manifest: readJson(path.join(root, dir, 'package.json')) }));
  });
}

/**
 * The packages in the order they can be published: each one after every
 * package of this repository it depends on, in any field. Ties go by name.
 */
export function releaseOrder(packages) {
  const names = new Set(packages.map((p) => p.manifest.name));
  const needs = new Map(
    packages.map(({ manifest }) => [
      manifest.name,
      DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})).filter(
        (dep) => names.has(dep) && dep !== manifest.name,
      ),
    ]),
  );
  const done = new Set();
  const order = [];
  while (order.length < packages.length) {
    const ready = packages
      .filter(
        ({ manifest }) => !done.has(manifest.name) && needs.get(manifest.name).every((dep) => done.has(dep)),
      )
      .sort((a, b) => (a.manifest.name < b.manifest.name ? -1 : 1));
    if (!ready.length) {
      const stuck = packages.map((p) => p.manifest.name).filter((name) => !done.has(name));
      throw new Error(`these packages depend on each other in a circle: ${stuck.join(', ')}`);
    }
    done.add(ready[0].manifest.name);
    order.push(ready[0]);
  }
  return order;
}

/**
 * Problems with what a package about to be published asks of the other
 * packages here. Each must be asked for as ^V (or ~V, or V), V being its
 * version in this commit: the one this package is built and tested with. A
 * range that still lets in an older release lets an app end up with a pair
 * that doesn't work together. (That V is on npm first is the release order's
 * job, and the publishing stops at the first package that fails.)
 */
export function dependencyProblems(packed, workspaces) {
  const problems = [];
  for (const field of RUNTIME_FIELDS) {
    for (const [dep, range] of Object.entries(packed[field] ?? {})) {
      const workspace = workspaces.find((w) => w.manifest.name === dep);
      if (!workspace) continue; // not from this repository
      const { version, private: isPrivate } = workspace.manifest;
      if (isPrivate) {
        problems.push(`${field} has ${dep}, which is private and never published`);
        continue;
      }
      const match = /^[~^]?(\S+)$/.exec(range);
      if (!match || match[1] !== version) {
        problems.push(
          `${field} asks for ${dep} "${range}"; ask for "^${version}", the version in this commit (README.md, "Releasing")`,
        );
      }
    }
  }
  return problems;
}

// What a tarball may hold ------------------------------------------------------

/** Every file a package.json points at, through any of its entry fields. */
export function entryPoints(manifest) {
  const found = new Set();
  const collect = (value) => {
    if (typeof value === 'string') {
      if (!value.includes('*')) found.add(path.posix.normalize(value));
    } else if (value && typeof value === 'object') {
      Object.values(value).forEach(collect);
    }
  };
  for (const field of [
    'main',
    'module',
    'browser',
    'types',
    'typings',
    'unpkg',
    'jsdelivr',
    'exports',
    'typesVersions',
    'bin',
  ]) {
    collect(manifest[field]);
  }
  return [...found];
}

/** The https form of a package.json repository, for comparing. */
const repositoryUrl = (repository) =>
  String(typeof repository === 'string' ? repository : (repository?.url ?? ''))
    .replace(/^git\+/, '')
    .replace(/^github:/, 'https://github.com/')
    .replace(/^git@github\.com:/, 'https://github.com/')
    .replace(/^git:\/\//, 'https://')
    .replace(/\.git$/, '');

const isCatchDev = (person) =>
  /^catch\.dev(?:\s|$)/.test(typeof person === 'string' ? person : (person?.name ?? ''));

/**
 * Problems with a packed package.json. The messages never repeat what they
 * found: a person's name or address must not reach a public log either.
 */
export function manifestProblems(manifest, { name, version, repository }) {
  const problems = [];
  if (manifest.name !== name || manifest.version !== version) {
    problems.push(`package.json is for ${manifest.name}@${manifest.version}, not ${name}@${version}`);
  }
  if (!isCatchDev(manifest.author)) problems.push('package.json: the author is not catch.dev');
  for (const field of ['contributors', 'maintainers']) {
    if ([].concat(manifest[field] ?? []).some((person) => !isCatchDev(person))) {
      problems.push(`package.json: ${field} names someone other than catch.dev`);
    }
  }
  const repo = `https://github.com/${repository}`;
  if (repositoryUrl(manifest.repository) !== repo) {
    problems.push(`package.json: repository is not ${repo}, which npm checks the provenance against`);
  }
  for (const [field, url] of [
    ['homepage', manifest.homepage],
    ['bugs', manifest.bugs?.url ?? manifest.bugs],
  ]) {
    if (url && !String(url).startsWith(repo) && !/^https:\/\/catch\.dev(?:[/#?]|$)/.test(url)) {
      problems.push(`package.json: ${field} points outside ${repo} and catch.dev`);
    }
  }
  for (const field of DEPENDENCY_FIELDS) {
    for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
      if (/^(?:workspace|link|portal|file):/.test(range)) {
        problems.push(
          `package.json: ${field} has ${dep} "${range}", which only resolves inside this repository`,
        );
      }
    }
  }
  return problems;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Ours, the domains reserved for examples, and the feedback widget's placeholder. */
const ALLOWED_EMAIL = /^(?:[^@]+@(?:[a-z0-9-]+\.)*(?:catch\.dev|example\.(?:com|org|net))|you@email\.com)$/i;
/** A home folder carries the name of the account that built the file. */
const HOME_PATH =
  /(?<![\w./-])(?:file:\/\/)?\/(?:Users|home)\/[\w.-]+|[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)[\w.-]+/g;

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

/** Problems in one file's text: addresses that aren't ours, and home folders. */
export function textProblems(file, text) {
  const problems = [];
  for (const match of text.matchAll(EMAIL)) {
    if (!ALLOWED_EMAIL.test(match[0])) {
      problems.push(`${file}:${lineAt(text, match.index)}: an email address that is not catch.dev's`);
    }
  }
  for (const match of text.matchAll(HOME_PATH)) {
    problems.push(`${file}:${lineAt(text, match.index)}: a path inside someone's home folder`);
  }
  return problems.slice(0, 5);
}

/** Problems with a source map: it may name sources only by relative paths. */
export function sourceMapProblems(file, map) {
  const absolute = (p) => typeof p === 'string' && /^(?:\/|file:|[A-Za-z]:[\\/])/.test(p);
  const problems = [];
  if (absolute(map.sourceRoot)) problems.push(`${file}: its sourceRoot is an absolute path`);
  if ((map.sources ?? []).some(absolute)) problems.push(`${file}: it names a source by an absolute path`);
  return problems;
}

/** Every file under a folder, as sorted relative paths with forward slashes. */
function listFiles(dir, prefix = '') {
  return readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .flatMap((entry) => {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      return entry.isDirectory() ? listFiles(dir, relative) : [relative];
    })
    .sort();
}

/** Everything wrong with an unpacked tarball (its package/ folder). */
export function tarballProblems(dir, expected) {
  const files = listFiles(dir);
  if (!files.includes('package.json')) return ['package.json is missing'];
  const manifest = readJson(path.join(dir, 'package.json'));
  const papers = ['package.json', 'LICENSE', 'README.md'];
  const problems = manifestProblems(manifest, expected);
  for (const paper of papers.slice(1)) {
    if (!files.includes(paper)) problems.push(`${paper} is missing`);
  }
  if (!files.some((file) => file.startsWith('dist/'))) problems.push('dist/ is missing');
  const extra = files.filter((file) => !papers.includes(file) && !file.startsWith('dist/'));
  if (extra.length)
    problems.push(`only dist/ and ${papers.join(', ')} belong in it, not ${extra.join(', ')}`);
  for (const entry of entryPoints(manifest)) {
    if (!files.includes(entry)) problems.push(`${entry} is named in package.json and missing`);
  }
  for (const file of files) {
    const text = readFileSync(path.join(dir, file), 'utf8');
    problems.push(...textProblems(file, text));
    const maps = [];
    if (file.endsWith('.map')) maps.push(text);
    for (const inline of text.matchAll(
      /sourceMappingURL=data:application\/json[^,]*;base64,([A-Za-z0-9+/=]+)/g,
    )) {
      maps.push(Buffer.from(inline[1], 'base64').toString('utf8'));
    }
    for (const map of maps) {
      try {
        problems.push(...sourceMapProblems(file, JSON.parse(map)));
      } catch {
        problems.push(`${file}: a source map that isn't JSON`);
      }
    }
  }
  return problems;
}

// Planning -------------------------------------------------------------------

/** npm's integrity string for a file: sha512, base64. */
export const integrityOf = (file) =>
  `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`;

/** The tarball's file name: @catch.dev/core 1.0.5 → catch.dev-core-1.0.5.tgz. */
const tarballName = (name, version) => `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`;

/**
 * Decides what to do with each publishable package, packs it into `out` and
 * checks the tarball. Talks to the world only through `npm`, `git`, `pack`
 * and `unpack`, which the tests replace.
 */
export function plan({ root, out, sha, repository, npm, git, pack, unpack }) {
  const workspaces = readWorkspaces(root);
  const publishable = releaseOrder(workspaces.filter((w) => !w.manifest.private));
  mkdirSync(out, { recursive: true });
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'release-'));
  const packages = [];
  try {
    for (const { dir, manifest } of publishable) {
      const { name, version } = manifest;
      const tag = `${name}@${version}`;
      const tarball = tarballName(name, version);
      pack(path.join(root, dir), path.join(out, tarball));
      const integrity = integrityOf(path.join(out, tarball));

      const contents = path.join(scratch, tarball);
      mkdirSync(contents);
      unpack(path.join(out, tarball), contents);
      const packageDir = path.join(contents, 'package');
      const files = existsSync(packageDir)
        ? listFiles(packageDir).map((file) => ({ file, size: statSync(path.join(packageDir, file)).size }))
        : [];
      const problems = existsSync(packageDir)
        ? tarballProblems(packageDir, { name, version, repository })
        : ['the tarball has no package/ folder'];

      const registry = npm.view(name) ?? { versions: [], latest: null };
      const npmIntegrity = registry.versions.includes(version)
        ? (npm.served(name, version)?.integrity ?? null)
        : null;
      const decision = decide({
        name,
        version,
        ...registry,
        integrity,
        npmIntegrity,
        tagCommit: git.tagCommit(tag),
        sha,
      });
      if (decision.action === 'publish' && existsSync(path.join(packageDir, 'package.json'))) {
        problems.push(...dependencyProblems(readJson(path.join(packageDir, 'package.json')), workspaces));
      }
      packages.push({ name, version, dir, tag, tarball, integrity, ...decision, problems, files });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return { sha, packages };
}

/** The packages a plan stops on: a failed decision, or a tarball with problems that would be published. */
export const failuresOf = (result) =>
  result.packages.filter((p) => p.action === 'fail' || (p.action === 'publish' && p.problems.length));

const todoOf = (result) => result.packages.filter((p) => p.action === 'publish' || p.action === 'tag');

/** One line per package, the way the log and the summary say what a plan would do. */
export function describe(p) {
  if (p.action === 'publish')
    return `would publish ${p.tag} as "${p.distTag}" (${p.reason}), then tag ${p.tag}`;
  if (p.action === 'tag') return `would tag ${p.tag} (${p.reason})`;
  if (p.action === 'fail') return `stops the release: ${p.tag}: ${p.reason}`;
  return `skip ${p.tag} (${p.reason})`;
}

const kilobytes = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;

/** The plan as the job summary shows it. */
export function planSummary(result, { dryRun, waits, refusals }) {
  const lines = [`## Release plan for ${short(result.sha)}${dryRun ? ' (dry run)' : ''}`, ''];
  lines.push('In release order, dependencies first:', '');
  for (const p of result.packages) lines.push(`1. ${describe(p)}`);
  lines.push('');
  const failures = failuresOf(result);
  for (const p of failures) {
    for (const problem of p.problems) lines.push(`- **${p.tag}**: ${problem}`);
    if (p.action === 'fail') lines.push(`- **${p.tag}**: ${p.reason}`);
  }
  for (const p of result.packages.filter((p) => !failures.includes(p))) {
    for (const problem of p.problems) lines.push(`- ${p.tag} (not being published): ${problem}`);
    if (p.warning) lines.push(`- ${p.warning}`);
  }
  if (refusals.length) lines.push(`- **Refused**: ${refusals.join('; ')}.`);
  if (failures.length || refusals.length) lines.push('', '**Nothing will be published.**');
  else if (!todoOf(result).length) lines.push('Nothing to release: every version is on npm and tagged.');
  else if (waits.length) lines.push(`**Nothing will be published**: ${waits.join('; ')}.`);
  else lines.push('**Publishing** in the order above.');
  lines.push('', '### Tarballs', '');
  for (const p of result.packages) {
    const total = p.files.reduce((sum, f) => sum + f.size, 0);
    lines.push(
      `<details><summary><code>${p.tarball}</code>: ${p.files.length} files, ${kilobytes(total)} unpacked</summary>`,
      '',
      '```',
      ...p.files.map((f) => `${String(f.size).padStart(8)}  ${f.file}`),
      '```',
      '',
      '</details>',
      '',
    );
  }
  return lines.join('\n');
}

// Publishing -------------------------------------------------------------------

/** Polls npm until it serves name@version. */
async function waitUntilServed(npm, { name, version }, { pollMs, timeoutMs, sleep }) {
  for (let waited = 0; ; waited += pollMs) {
    const served = npm.served(name, version);
    if (served?.version === version) return served;
    if (waited >= timeoutMs) {
      throw new Error(`npm still doesn't serve ${name}@${version} after ${Math.round(timeoutMs / 1000)} s`);
    }
    await sleep(pollMs);
  }
}

/** Publishes one package unless npm has it, checks what npm serves, tags it. Notes each step in `done`. */
async function release(p, { dir, sha, npm, git, done, pollMs, timeoutMs, sleep }) {
  const tarball = path.join(dir, p.tarball);
  if (integrityOf(tarball) !== p.integrity)
    throw new Error(`${p.tarball} is not the tarball the plan checked`);
  const registry = npm.view(p.name) ?? { versions: [], latest: null };
  if (registry.versions.includes(p.version)) {
    done.push('was on npm already');
  } else {
    const again = decide({ ...p, ...registry, npmIntegrity: null, tagCommit: null, sha });
    if (again.action !== 'publish') throw new Error(`${p.tag}: ${again.reason}`);
    npm.publish(tarball, again.distTag);
    done.push(`published as "${again.distTag}"`);
  }
  const served = await waitUntilServed(npm, p, { pollMs, timeoutMs, sleep });
  if (served.integrity !== p.integrity) {
    throw new Error(`npm serves a different tarball for ${p.tag} than the one checked here`);
  }
  done.push('npm serves this tarball');
  if (git.remoteHasTag(p.tag)) {
    done.push('the tag was there already');
  } else {
    git.tag(p.tag, sha, `${p.name} ${p.version}`);
    git.push(p.tag);
    done.push(`tagged ${short(sha)}`);
  }
}

/**
 * Publishes and tags what the plan in `dir` lists, in its order, and pushes
 * what it did onto `results` as it goes. Each package: published unless npm
 * has it already (a re-run skips what an earlier one did), then npm must serve
 * exactly the tarball checked here, then the tag, unless it exists. The first
 * thing that goes wrong stops it: the packages after, which may depend on that
 * one, wait for a re-run.
 */
export async function publish({
  dir,
  sha,
  npm,
  git,
  results = [],
  pollMs = 5000,
  timeoutMs = 120000,
  sleep,
}) {
  sleep ??= (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const planned = readJson(path.join(dir, 'plan.json'));
  if (planned.sha !== sha) throw new Error(`the plan is for ${short(planned.sha)}, not ${short(sha)}`);
  const todo = todoOf(planned);
  // Fails before anything is published when the token doesn't work. What it
  // answers (the account's name) is not printed.
  if (todo.some((p) => p.action === 'publish')) npm.whoami();
  for (const [index, p] of todo.entries()) {
    const done = [];
    try {
      await release(p, { dir, sha, npm, git, done, pollMs, timeoutMs, sleep });
    } catch (error) {
      results.push({ tag: p.tag, done: [...done, `stopped: ${error.message}`] });
      for (const later of todo.slice(index + 1)) results.push({ tag: later.tag, done: ['not reached'] });
      throw error;
    }
    results.push({ tag: p.tag, done });
    console.log(`${p.tag}: ${done.join(', ')}`);
  }
  return results;
}

// The command line -------------------------------------------------------------

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  return result;
}

function check(command, args, options) {
  const result = run(command, args, options);
  if (result.status !== 0) {
    const said = `${result.stderr}\n${result.stdout}`.trim().split('\n').slice(-6).join(' / ');
    throw new Error(`${command} ${args[0]} failed (exit ${result.status}): ${said}`);
  }
  return result.stdout;
}

const notFound = (result) => /\bE404\b/.test(`${result.stdout}${result.stderr}`);

/** The npm registry, through the npm command. */
export const npmCli = {
  /** { versions, latest } of a package, or null when npm has never had it. */
  view(name) {
    const result = run('npm', ['view', name, 'versions', 'dist-tags', '--json', '--prefer-online']);
    if (result.status !== 0) {
      if (notFound(result)) return null;
      throw new Error(`npm view ${name} failed: ${result.stderr.trim().split('\n').pop()}`);
    }
    const data = JSON.parse(result.stdout || '{}');
    return { versions: [].concat(data.versions ?? []), latest: data['dist-tags']?.latest ?? null };
  },
  /** { version, integrity } of the version npm serves, or null. */
  served(name, version) {
    const result = run('npm', [
      'view',
      `${name}@${version}`,
      'version',
      'dist.integrity',
      '--json',
      '--prefer-online',
    ]);
    if (result.status !== 0) {
      if (notFound(result)) return null;
      throw new Error(`npm view ${name}@${version} failed: ${result.stderr.trim().split('\n').pop()}`);
    }
    if (!result.stdout.trim()) return null;
    const data = JSON.parse(result.stdout);
    return { version: data.version, integrity: data['dist.integrity'] };
  },
  /** Throws unless the token works. Says nothing: npm's answer is the account's name. */
  whoami() {
    check('npm', ['whoami']);
  },
  publish(tarball, distTag) {
    // A tarball, so no package script runs: npm gets the bytes the plan
    // checked. Its output goes to the log, provenance links and all.
    const args = [
      'publish',
      tarball,
      '--access',
      'public',
      '--tag',
      distTag,
      '--provenance',
      '--ignore-scripts',
    ];
    const result = run('npm', args, { stdio: 'inherit' });
    if (result.status !== 0)
      throw new Error(
        `npm publish ${path.basename(tarball)} failed (exit ${result.status}); its output is above`,
      );
  },
};

/** The repository at `root`, through the git command. */
export function gitCli(root) {
  const git = (args, options = {}) => run('git', args, { cwd: root, ...options });
  return {
    head: () => check('git', ['rev-parse', 'HEAD'], { cwd: root }).trim(),
    tagCommit(tag) {
      const result = git(['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`]);
      return result.status === 0 ? result.stdout.trim() : null;
    },
    isOnMain(sha) {
      if (git(['rev-parse', '-q', '--verify', 'refs/remotes/origin/main']).status !== 0) {
        throw new Error(
          'there is no origin/main here to compare with: check out with the whole history (fetch-depth: 0)',
        );
      }
      return git(['merge-base', '--is-ancestor', sha, 'refs/remotes/origin/main']).status === 0;
    },
    remoteHasTag: (tag) =>
      check('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], { cwd: root }).trim() !== '',
    tag(tag, sha, message) {
      const env = { ...process.env, GIT_COMMITTER_NAME: TAGGER.name, GIT_COMMITTER_EMAIL: TAGGER.email };
      check(
        'git',
        [
          '-c',
          `user.name=${TAGGER.name}`,
          '-c',
          `user.email=${TAGGER.email}`,
          'tag',
          '-a',
          tag,
          '-m',
          message,
          sha,
        ],
        { cwd: root, env },
      );
    },
    push: (tag) => check('git', ['push', 'origin', `refs/tags/${tag}`], { cwd: root }),
  };
}

/** `yarn pack`, which writes workspace: ranges out as the versions they stand for. */
export const yarnPack = (packageDir, file) => check('yarn', ['pack', '--out', file], { cwd: packageDir });
export const untar = (file, dir) => check('tar', ['-xzf', file, '-C', dir]);

const appendTo = (variable, text) => {
  if (process.env[variable]) appendFileSync(process.env[variable], `${text}\n`);
};

/** A GitHub Actions annotation: one line, with %, CR and LF escaped as the runner wants them. */
const annotate = (level, text) =>
  console.log(`::${level}::${String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);

async function main([command, ...args]) {
  const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const git = gitCli(root);
  const sha = process.env.RELEASE_SHA || git.head();
  const env = process.env;

  if (command === 'plan') {
    const out = path.resolve(option('--out') ?? 'release');
    const repository = env.GITHUB_REPOSITORY || 'catchdotdev/js';
    const result = plan({ root, out, sha, repository, npm: npmCli, git, pack: yarnPack, unpack: untar });
    writeFileSync(path.join(out, 'plan.json'), `${JSON.stringify(result, null, 2)}\n`);
    const dryRun = env.RELEASE_DRY_RUN !== 'false';
    const todo = todoOf(result).length;
    const verdict = gate({
      todo,
      dryRun,
      onMain: git.isOnMain(sha),
      sha,
      mainHead: env.RELEASE_MAIN_HEAD || null,
      tokenSet: env.NPM_TOKEN_SET === 'true',
      repoPrivate: env.REPOSITORY_PRIVATE !== 'false',
    });
    for (const p of result.packages) console.log(describe(p));
    const failures = failuresOf(result);
    for (const p of failures) {
      for (const problem of [...p.problems, ...(p.action === 'fail' ? [p.reason] : [])]) {
        annotate('error', `${p.tag}: ${problem}`);
      }
    }
    for (const p of result.packages) if (p.warning) annotate('warning', p.warning);
    for (const refusal of verdict.refusals) annotate('error', `Refusing to release: ${refusal}.`);
    if (!failures.length && !verdict.refusals.length && todo && verdict.waits.length) {
      annotate(dryRun ? 'notice' : 'warning', `Nothing was published: ${verdict.waits.join('; ')}.`);
    }
    const summary = planSummary(result, { dryRun, ...verdict });
    if (env.GITHUB_STEP_SUMMARY) appendTo('GITHUB_STEP_SUMMARY', summary);
    else console.log(`\n${summary}`);
    const publishing = verdict.publish && !failures.length;
    appendTo('GITHUB_OUTPUT', `sha=${sha}\ntodo=${todo}\npublish=${publishing}`);
    if (failures.length || verdict.refusals.length) process.exitCode = 1;
    return;
  }

  if (command === 'publish') {
    const results = [];
    try {
      await publish({ dir: path.resolve(option('--dir') ?? 'release'), sha, npm: npmCli, git, results });
    } finally {
      const rows = results.map((r) => `| \`${r.tag}\` | ${r.done.join(', ')} |`);
      const stopped = results.some(
        (r) => r.done.at(-1) === 'not reached' || r.done.at(-1).startsWith('stopped'),
      );
      const after = stopped
        ? ['', 'Re-run the failed jobs once the cause is fixed: what npm has is skipped.']
        : [];
      appendTo(
        'GITHUB_STEP_SUMMARY',
        [
          `## Released from ${short(sha)}`,
          '',
          '| Package | Result |',
          '|---|---|',
          ...rows,
          ...after,
          '',
        ].join('\n'),
      );
    }
    return;
  }

  console.error('usage: node scripts/release.mjs plan --out <dir> | publish --dir <dir>');
  process.exitCode = 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    annotate('error', error.message);
    process.exitCode = 1;
  });
}
