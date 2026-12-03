// Releases the packages in this repository: every one whose version npm
// doesn't have yet. The Release workflow (.github/workflows/release.yml) runs
// it once CI has passed on main. README.md ("Releasing") says how to use it.
//
//   node scripts/release.mjs plan --out <dir>
//     The plan job, after `yarn install` and `yarn build`. Packs every
//     publishable package with `yarn pack` into <dir>, runs every check, and
//     says what a release would do: the log, the job summary, <dir>/plan.json.
//     The dependencies' install and build scripts ran before it, so it holds
//     no credentials, and nothing it writes is trusted.
//
//   node scripts/release.mjs publish --dir <dir>
//     The publish job, which installs nothing. It takes only the tarballs from
//     <dir>: names, versions and order come from its own checkout, and every
//     check runs again on the tarballs before npm sees one. Then it publishes
//     what npm doesn't have, dependencies first, waits until npm serves each
//     version, and tags the commit <name>@<version>.
//
// What they read from the environment:
//   RELEASE_SHA                 the commit CI passed on (default: HEAD)
//   RELEASE_MAIN_HEAD           the commit the workflow runs for, which npm's
//                               provenance names (default: HEAD)
//   RELEASE_DRY_RUN             "false" for a real plan; anything else is a dry run
//   RELEASE_ALLOW_VERSION_JUMP  "true" to release a version that skips some
//   REPOSITORY_PRIVATE          "false" when the repository is public
//   NODE_AUTH_TOKEN             npm's token, publish only
//   RELEASE_NPM_FOLDER          tests only: the npm whose pacote reads the tarballs
//
// The rules are the exported functions; release.test.mjs tests them.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';

/** Who the release tags say made them. Never a person: this repository is public. */
export const TAGGER = { name: 'mecatchdev', email: 'me@catch.dev' };

const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'];
/** The fields that decide what an app installs with a package. */
const RUNTIME_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies'];
/** Scripts npm runs on every install of a package. */
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall'];
const NPM_REGISTRY = 'https://registry.npmjs.org';
/** What in a commit message makes GitHub skip CI for it. */
const SKIP_CI = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]/i;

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
const releaseOf = (version) => parseVersion(version).release.join('.');
const newestOf = (versions) =>
  versions.reduce((newest, v) => (newest === null || compareVersions(v, newest) > 0 ? v : newest), null);
const short = (sha) => String(sha).slice(0, 7);

/** The versions that may follow a release: its next patch, minor and major. */
export function nextVersions(version) {
  const [major, minor, patch] = parseVersion(version).release;
  return [`${major}.${minor}.${patch + 1}`, `${major}.${minor + 1}.0`, `${major + 1}.0.0`];
}

// The decisions --------------------------------------------------------------

/**
 * What the release does with one package, from what npm and git say about it:
 *   versions          every version npm has ([] when npm has never had the package)
 *   latest            npm's `latest` dist-tag
 *   contents          this commit's tarball, unzipped: a hash of the tar inside
 *   npmContents       the same of the tarball npm serves for this version, when it has it
 *   tagCommit         the commit the tag <name>@<version> marks, or null
 *   provenanceCommit  the commit of main that npm's provenance for this version names
 *   sha               the commit being released
 *   allowVersionJump  asked for by hand: any higher version, not only the next ones
 * Returns { action, reason, distTag?, tagAt?, warning? }. The actions:
 *   publish  npm doesn't have this version: publish it, then tag `sha`
 *   tag      npm has it, untagged: tag the commit its provenance names
 *   skip     nothing to do
 *   fail     not released, nor anything that depends on it
 */
export function decide({
  name,
  version,
  versions,
  latest,
  contents,
  npmContents,
  tagCommit,
  provenanceCommit,
  sha,
  allowVersionJump = false,
}) {
  const tag = `${name}@${version}`;
  if (versions.includes(version)) {
    // The same commit packs to the same tar (the gzip around it can change
    // with zlib), so another tar means the package changed after this
    // version went out, and its version didn't.
    const changed =
      npmContents && contents && npmContents !== contents
        ? `${tag} has changed since npm got it, and its version hasn't: raise the version to release the change.`
        : null;
    if (tagCommit) return { action: 'skip', reason: 'on npm and tagged', warning: changed ?? undefined };
    if (provenanceCommit) {
      const reason = `on npm, not tagged yet: npm's provenance names ${short(provenanceCommit)}`;
      return { action: 'tag', tagAt: provenanceCommit, reason, warning: changed ?? undefined };
    }
    const untagged = `${tag} has no tag, and npm's provenance names no commit of main to give it one: tag it by hand.`;
    return {
      action: 'skip',
      reason: 'on npm, not tagged',
      warning: [changed, untagged].filter(Boolean).join(' '),
    };
  }
  const prerelease = isPrerelease(version);
  const newestRelease = newestOf(versions.filter((v) => !isPrerelease(v)));
  // A release goes above every release npm has, a prerelease above every
  // version: a 1.0.6 fix still goes out while 1.1.0-beta.0 is on npm.
  const above = prerelease ? newestOf(versions) : newestRelease;
  if (above && compareVersions(version, above) <= 0) {
    const kind = prerelease ? 'version' : 'release';
    return {
      action: 'fail',
      reason: `${version} is not above ${above}, the newest ${kind} on npm. Raise it.`,
    };
  }
  if (tagCommit && tagCommit !== sha) {
    return {
      action: 'fail',
      reason: `the tag ${tag} already marks ${short(tagCommit)}, and npm doesn't have ${version}. Delete the tag, or raise the version.`,
    };
  }
  const distTag = prerelease ? 'next' : 'latest';
  // `latest` only ever moves up. The rule above already sees to it when
  // latest is a release npm has; this says so on its own.
  if (distTag === 'latest' && latest && compareVersions(version, latest) <= 0) {
    return { action: 'fail', reason: `${version} would move latest down from ${latest}.` };
  }
  const reason = versions.length ? `npm has up to ${newestOf(versions)}` : 'not on npm yet';
  // A typo guard. A package's first version goes out as it is; after that,
  // only the next patch, minor or major (or a prerelease of one).
  if (newestRelease && !nextVersions(newestRelease).includes(releaseOf(version))) {
    const skips = `${version} skips versions: after ${newestRelease} come ${nextVersions(newestRelease).join(', ')}`;
    if (!allowVersionJump) {
      return {
        action: 'fail',
        reason: `${skips}. Fix the version, or release it by hand with allow_version_jump.`,
      };
    }
    return {
      action: 'publish',
      distTag,
      reason,
      warning: `${skips}; released anyway, as allow_version_jump asked.`,
    };
  }
  return { action: 'publish', distTag, reason };
}

/**
 * Whether a release may publish now, from where it runs:
 *   sha             the commit CI passed on
 *   mainHead        the commit the workflow runs for, which npm's provenance names
 *   mainNow         main's newest commit, as this job fetched it: a re-run keeps
 *                   its first run's mainHead, so it must not go by that alone
 *   mainNowSkipsCi  whether that commit skipped CI, so no run follows it
 *   tokenSet        undefined where the token can't be seen (the plan job)
 * Refusals fail the run; reasons to wait leave it green and publish nothing.
 */
export function gate({ dryRun, sha, mainHead, onMain, mainNow, mainNowSkipsCi, repoPrivate, tokenSet }) {
  const refusals = [];
  const waits = [];
  if (dryRun) waits.push('this is a dry run');
  if (!onMain) {
    if (dryRun) waits.push(`${short(sha)} is not on main, and a real run would refuse it`);
    else refusals.push(`${short(sha)} is not on main`);
  } else {
    const newer = [mainNow, mainHead].find((commit) => commit && commit !== sha);
    if (newer && newer === mainNow && mainNowSkipsCi) {
      waits.push(`main has moved on to ${short(newer)}, which skipped CI: the next push to main releases`);
    } else if (newer) {
      waits.push(`main has moved on to ${short(newer)}, and its own CI run releases it`);
    }
  }
  if (repoPrivate)
    waits.push('the repository is private, and npm takes provenance only from public repositories');
  if (tokenSet === false) waits.push('the npm environment has no NPM_TOKEN secret');
  return { refusals, waits };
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

/** The packages of `names` a manifest depends on, in any field. */
const dependsOn = (manifest, names) =>
  [...new Set(DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})))].filter(
    (dep) => names.has(dep) && dep !== manifest.name,
  );

/**
 * The packages in the order they can be published: each one after every
 * package of this repository it depends on, in any field. Ties go by name.
 */
export function releaseOrder(packages) {
  const names = new Set(packages.map((p) => p.manifest.name));
  const needs = new Map(packages.map(({ manifest }) => [manifest.name, dependsOn(manifest, names)]));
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
 * that doesn't work together.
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

/**
 * Marks what can't be released. A package is refused when its decision
 * failed, or when it would be published with problems; a package to publish
 * that depends on a refused one, directly or through others, is blocked.
 * The rest go ahead: one package's mistake doesn't hold up the others.
 */
export function markBlocked(packages, workspaces) {
  const names = new Set(packages.map((p) => p.name));
  const held = new Map(); // a package → the refused one that holds it back
  for (const p of packages) {
    const manifest = workspaces.find((w) => w.manifest.name === p.name)?.manifest ?? {};
    const cause = dependsOn(manifest, names)
      .map((dep) => held.get(dep))
      .find(Boolean);
    p.refused = p.action === 'fail' || (p.action === 'publish' && p.problems.length > 0);
    if (cause && !p.refused && p.action === 'publish') p.blockedBy = cause;
    if (p.refused) held.set(p.name, p.name);
    else if (cause) held.set(p.name, cause);
  }
  return packages;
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
  const fields = ['main', 'module', 'browser', 'types', 'typings', 'unpkg', 'jsdelivr', 'exports'];
  for (const field of [...fields, 'typesVersions', 'bin']) collect(manifest[field]);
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
  for (const script of INSTALL_SCRIPTS) {
    if (manifest.scripts?.[script] !== undefined) {
      problems.push(`package.json: scripts.${script} would run on every install of the package`);
    }
  }
  const registry = manifest.publishConfig?.registry;
  if (registry !== undefined && String(registry).replace(/\/+$/, '') !== NPM_REGISTRY) {
    problems.push(`package.json: publishConfig.registry is not ${NPM_REGISTRY}`);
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
/** Ours, the domains reserved for examples, the feedback widget's placeholder, and GitHub's SSH user. */
const ALLOWED_EMAIL =
  /^(?:[^@]+@(?:[a-z0-9-]+\.)*(?:catch\.dev|example\.(?:com|org|net))|you@email\.com|git@github\.com)$/i;
/** A home folder carries the name of the account that built the file. */
const HOME_PATH =
  /(?<![\w./-])(?:file:\/\/)?\/(?:Users|home)\/[\w.-]+|[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)[\w.-]+/g;
/** A GitHub address names its owner, which must be ours: github.com/<owner>, <owner>.github.io. */
const GITHUB_OWNER = /(?:github\.com|githubusercontent\.com)[/:]([\w.-]+)|([\w-]+)\.github\.io/gi;

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

/** Problems in one file's text: addresses and GitHub owners that aren't ours, and home folders. */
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
  for (const match of text.matchAll(GITHUB_OWNER)) {
    if ((match[1] ?? match[2]).toLowerCase() !== 'catchdotdev') {
      problems.push(`${file}:${lineAt(text, match.index)}: a GitHub address outside catchdotdev`);
    }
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

/** What may sit in dist/: code, declarations, source maps, and the CommonJS build's package.json. */
const DIST_FILE = /^dist\/(?:[^/.][^/]*\/)*[^/.][^/]*\.(?:js|cjs|mjs|d\.ts|map)$|^dist\/cjs\/package\.json$/;
const TEST_FILE = /(?:^|\/)(?:__tests__|__mocks__)\/|\.(?:test|spec)\.[^/]+$/;

const MEMBER_TYPES = {
  1: 'a hard link',
  2: 'a symbolic link',
  3: 'a character device',
  4: 'a block device',
  5: 'a folder',
  6: 'a FIFO',
  7: 'a contiguous file',
  g: 'a global extended header',
  x: 'an extended header',
  K: 'a GNU long link name',
  L: 'a GNU long name',
};

/**
 * The members of a gzipped tar that `yarn pack` wrote, or an error naming the
 * first member whose header it didn't write. Tar readers part ways over
 * anything else (npm's reads a name's prefix only for version "00", a checksum
 * across 12 bytes, a folder as having no body), so only yarn's exact header
 * passes: a plain file, "ustar\0" version "00", a checksum of six octal digits
 * then a space and a NUL, a size of eleven digits then a space, no link name,
 * no name prefix. The first zero block ends the members; only zeros follow.
 */
export function tarMembers(gzipped) {
  const data = gunzipSync(gzipped);
  const members = [];
  let offset = 0;
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const field = (start, end) => header.subarray(start, end).toString('latin1');
    const empty = (start, end) => header.subarray(start, end).every((byte) => byte === 0);
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const unlike = (what) =>
      new Error(`${name || 'a member with no name'}: ${what}, not a header yarn pack writes`);
    // npm's reader cuts a name at its NUL only up to a newline: yarn pads the rest with zeros.
    const end = header.indexOf(0);
    if (end !== -1 && end < 100 && !empty(end, 100)) throw unlike('bytes after the end of its name');
    const type = field(156, 157);
    if (type !== '0') throw unlike(MEMBER_TYPES[type] ?? `a member of type "${type}"`);
    if (field(257, 265) !== 'ustar\u0000' + '00') throw unlike('another tar format');
    if (!/^[0-7]{6} \0$/.test(field(148, 156))) throw unlike('a checksum written another way');
    if (!/^[0-7]{11} $/.test(field(124, 136))) throw unlike('a size written another way');
    if (!empty(345, 500)) throw unlike('a name prefix');
    if (!empty(157, 257)) throw unlike('a link name');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
    if (sum !== parseInt(field(148, 154), 8)) throw unlike('a wrong checksum');
    members.push({ name, type });
    offset += 512 + Math.ceil(parseInt(field(124, 135), 8) / 512) * 512;
  }
  if (offset > data.length) throw new Error('the archive ends inside a member');
  if (data.subarray(offset).some((byte) => byte !== 0))
    throw new Error('there is more after the first zero block');
  return members;
}

/**
 * Problems with where a tarball's members go. npm strips the first folder of
 * every member, whatever it is called, so anything outside package/ would
 * merge into the package unchecked. Each member is under package/, named
 * once, by a plain path.
 */
export function memberProblems(members) {
  const problems = [];
  const seen = new Set();
  for (const { name } of members) {
    if (!name.startsWith('package/')) {
      problems.push(`${name}: outside package/`);
    } else if (
      /[\\\u0000-\u001f\u007f]/.test(name) ||
      name.split('/').some((part) => ['', '.', '..'].includes(part))
    ) {
      problems.push(`${name}: not a plain path`);
    } else if (seen.has(name)) {
      problems.push(`${name}: in the tarball twice`);
    }
    seen.add(name);
  }
  const more = problems.length > 5 ? [`and ${problems.length - 5} more`] : [];
  return [...problems.slice(0, 5), ...more];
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
  let manifest;
  try {
    // As npm reads it: a byte-order mark at the start is dropped.
    manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return ['package.json is not JSON'];
  }
  const papers = ['package.json', 'LICENSE', 'README.md'];
  const problems = manifestProblems(manifest, expected);
  for (const paper of papers.slice(1)) {
    if (!files.includes(paper)) problems.push(`${paper} is missing`);
  }
  if (!files.some((file) => file.startsWith('dist/'))) problems.push('dist/ is missing');
  const extra = files.filter((file) => !papers.includes(file) && !file.startsWith('dist/'));
  if (extra.length)
    problems.push(`only dist/ and ${papers.join(', ')} belong in it, not ${extra.join(', ')}`);
  for (const file of files.filter((f) => f.startsWith('dist/'))) {
    if (!DIST_FILE.test(file)) problems.push(`${file}: dist/ holds only code, declarations and source maps`);
    else if (TEST_FILE.test(file)) problems.push(`${file}: a test file`);
  }
  for (const entry of entryPoints(manifest)) {
    if (!files.includes(entry)) problems.push(`${entry} is named in package.json and missing`);
  }
  for (const file of files) {
    // The tarball isn't trusted: a link in it would have these checks read a file outside it.
    if (!lstatSync(path.join(dir, file)).isFile()) {
      problems.push(`${file}: not a plain file`);
      continue;
    }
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

// Planning and publishing share this -------------------------------------------

/** npm's integrity string for a file: sha512, base64. */
export const integrityOf = (file) =>
  `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}`;

/**
 * The folder of the npm that publishes: `npm root -g`'s npm, which must be the
 * npm on the PATH. (RELEASE_NPM_FOLDER, where a test puts a stand-in on the PATH.)
 */
export function npmFolder() {
  if (process.env.RELEASE_NPM_FOLDER) return process.env.RELEASE_NPM_FOLDER;
  const folder = path.join(check('npm', ['root', '--global']).trim(), 'npm');
  const onPath = check('npm', ['--version']).trim();
  const there = existsSync(path.join(folder, 'package.json'))
    ? readJson(path.join(folder, 'package.json')).version
    : null;
  if (there !== onPath)
    throw new Error(`the npm in ${folder} (${there}) isn't the npm on the PATH (${onPath})`);
  return folder;
}

/** The pacote inside that npm, which reads a tarball exactly as its npm publish will. */
export function npmPacote(folder, cache) {
  const pacote = createRequire(path.join(folder, 'package.json'))('pacote');
  return {
    extract: (file, into) => pacote.extract(`file:${file}`, into, { cache }),
    manifest: (file) => pacote.manifest(`file:${file}`, { cache, fullMetadata: true, fullReadJson: true }),
  };
}

/**
 * Every check, on what npm itself makes of a tarball: the tree its pacote
 * unpacks into `into`, and the manifest it reads, which npm publish sends.
 */
export async function packedProblems(file, into, expected, pacote) {
  let manifest;
  try {
    await pacote.extract(file, into);
    manifest = await pacote.manifest(file);
  } catch (error) {
    return { problems: [`npm can't read it: ${error.message}`], files: [], manifest: null };
  }
  const files = listFiles(into).map((f) => ({ file: f, size: lstatSync(path.join(into, f)).size }));
  const problems = [...tarballProblems(into, expected), ...manifestProblems(manifest, expected)];
  return { problems: [...new Set(problems)], files, manifest };
}

/**
 * The package.json `yarn pack` writes for a workspace: the checkout's, its
 * workspace: ranges written out as versions (* as V, ^ as ^V, ~ as ~V, a
 * range as itself), with two-space indents and no newline at the end. The
 * seven packages' real tarballs match it byte for byte. yarn also copies some
 * publishConfig fields (main, exports, bin, ...) into the manifest: none of
 * ours has one, so one is refused here rather than modelled on a guess.
 */
export function packedManifest(manifest, versionOf) {
  const packed = structuredClone(manifest);
  for (const key of Object.keys(packed.publishConfig ?? {})) {
    if (!['access', 'registry'].includes(key)) {
      throw new Error(`publishConfig.${key} changes what yarn pack writes, which the release doesn't model`);
    }
  }
  for (const field of DEPENDENCY_FIELDS) {
    for (const [dep, range] of Object.entries(packed[field] ?? {})) {
      if (!String(range).startsWith('workspace:')) continue;
      const selector = range.slice('workspace:'.length);
      const version = versionOf(dep);
      if (version && selector === '*') packed[field][dep] = version;
      else if (version && (selector === '^' || selector === '~'))
        packed[field][dep] = `${selector}${version}`;
      else if (version && /^[~^]?\d+\.\d+\.\d+\S*$/.test(selector)) packed[field][dep] = selector;
      else throw new Error(`${field} has ${dep} "${range}", which the release doesn't model`);
    }
  }
  return JSON.stringify(packed, null, 2);
}

/**
 * Problems with what a tarball took from the commit. Its package.json must be
 * exactly what yarn pack writes for the checkout's: no field added or changed
 * (a dependency, a bin, a script would reach every install). README.md and
 * LICENSE must be the checkout's own. (dist/ is built, and can't be compared.)
 */
export function commitProblems(unpacked, source, versionOf) {
  const problems = [];
  const file = (dir, name) => (existsSync(path.join(dir, name)) ? readFileSync(path.join(dir, name)) : null);
  let expected;
  try {
    expected = packedManifest(readJson(path.join(source, 'package.json')), versionOf);
  } catch (error) {
    return [`package.json: ${error.message}`];
  }
  const actual = file(unpacked, 'package.json')?.toString('utf8');
  if (actual !== undefined && actual !== expected) {
    let fields = [];
    try {
      const [ours, theirs] = [JSON.parse(expected), JSON.parse(actual)];
      fields = [...new Set([...Object.keys(ours), ...Object.keys(theirs)])]
        .filter((key) => !isDeepStrictEqual(ours[key], theirs[key]))
        .map((key) => (/^[\w.@$-]{1,40}$/.test(key) ? key : 'a field with an odd name'));
    } catch {
      // not JSON: said below
    }
    problems.push(
      fields.length
        ? `package.json differs from this commit's in ${fields.slice(0, 5).join(', ')}`
        : `package.json is written differently from what yarn pack writes for this commit`,
    );
  }
  for (const paper of ['README.md', 'LICENSE']) {
    const theirs = file(unpacked, paper);
    if (theirs && !theirs.equals(file(source, paper) ?? Buffer.alloc(0)))
      problems.push(`${paper} differs from this commit's`);
  }
  return problems;
}

/** The tarball's file name: @catch.dev/core 1.0.5 → catch.dev-core-1.0.5.tgz. */
export const tarballName = (name, version) => `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`;

/**
 * What the release would do with each publishable package, in release order.
 * Names, versions and order come from the checkout at `root`. Each package's
 * tarball is read from `dir`: its members must be the plain files yarn pack
 * writes, under package/, and then every check runs on what npm's own pacote
 * makes of it. Then npm and git are asked about it. Talks to the world only
 * through `npm`, `git` and `pacote`, which the tests can replace.
 */
export async function assess({ root, dir, sha, repository, npm, git, pacote, allowVersionJump = false }) {
  const workspaces = readWorkspaces(root);
  const order = releaseOrder(workspaces.filter((w) => !w.manifest.private));
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'release-'));
  const packages = [];
  try {
    for (const { dir: folder, manifest } of order) {
      const { name, version } = manifest;
      const p = {
        name,
        version,
        dir: folder,
        tag: `${name}@${version}`,
        tarball: tarballName(name, version),
      };
      p.integrity = null;
      p.contents = null;
      p.files = [];
      p.problems = [];
      let packed = null;
      const file = path.join(dir, p.tarball);
      if (!existsSync(file)) {
        p.problems.push(`${p.tarball} is missing`);
      } else {
        const gzipped = readFileSync(file);
        p.integrity = integrityOf(file);
        try {
          p.problems.push(...memberProblems(tarMembers(gzipped)));
          p.contents = createHash('sha512').update(gunzipSync(gzipped)).digest('base64');
        } catch (error) {
          p.problems.push(`${p.tarball} can't be read: ${error.message}`);
        }
      }
      // Then what the npm that publishes will make of it, its members known to be yarn's.
      if (existsSync(file) && !p.problems.length) {
        const read = await packedProblems(
          file,
          path.join(scratch, p.tarball),
          { name, version, repository },
          pacote,
        );
        p.problems.push(...read.problems);
        p.files = read.files;
        packed = read.manifest;
        if (packed) {
          const versionOf = (dep) => workspaces.find((w) => w.manifest.name === dep)?.manifest.version;
          p.problems.push(
            ...commitProblems(path.join(scratch, p.tarball), path.join(root, folder), versionOf),
          );
        }
      }

      const registry = npm.view(name) ?? { versions: [], latest: null };
      const onNpm = registry.versions.includes(version);
      const npmContents = onNpm ? await npm.contentsOf(name, version) : null;
      const tagCommit = git.tagCommit(p.tag);
      let provenanceCommit = null;
      if (onNpm && !tagCommit) {
        const named = await npm.provenanceCommit(name, version, repository);
        if (named && git.isOnMain(named)) provenanceCommit = named;
      }
      const decision = decide({
        name,
        version,
        ...registry,
        contents: p.contents,
        npmContents,
        tagCommit,
        provenanceCommit,
        sha,
        allowVersionJump,
      });
      Object.assign(p, decision);
      if (p.action === 'publish' && packed) p.problems.push(...dependencyProblems(packed, workspaces));
      packages.push(p);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return { sha, packages: markBlocked(packages, workspaces) };
}

/** Packs every publishable package into `out` (`pack` is `yarn pack` but in tests), then assesses the tarballs. */
export async function plan({ root, out, pack, ...rest }) {
  mkdirSync(out, { recursive: true });
  for (const { dir, manifest } of readWorkspaces(root).filter((w) => !w.manifest.private)) {
    pack(path.join(root, dir), path.join(out, tarballName(manifest.name, manifest.version)));
  }
  return assess({ root, dir: out, ...rest });
}

export const refusedOf = (assessed) => assessed.packages.filter((p) => p.refused);

/** One line per package: what the release would do with it, or why it won't. */
export function describe(p) {
  if (p.action === 'fail') return `refused: ${p.tag}: ${p.reason}`;
  if (p.refused) {
    const more = p.problems.length > 1 ? ` (and ${p.problems.length - 1} more)` : '';
    return `refused: ${p.tag}: ${p.problems[0]}${more}`;
  }
  if (p.blockedBy) return `blocked: ${p.tag}: it needs ${p.blockedBy}, which is refused`;
  if (p.action === 'publish')
    return `would publish ${p.tag} as "${p.distTag}" (${p.reason}), then tag ${p.tag}`;
  if (p.action === 'tag') return `would tag ${p.tag} at ${short(p.tagAt)} (${p.reason})`;
  return `skip ${p.tag} (${p.reason})`;
}

// Publishing -------------------------------------------------------------------

/**
 * How long npm may take to serve a version it has accepted. It scans each one before letting
 * it out: 77 to 309 s for our first seven (Dec 3, 2026, UTC), over ten minutes for some of
 * other people's. When it isn't out by then, the packages after it are not sent, and the run
 * has to be started again.
 */
const SERVED_WITHIN_MS = 15 * 60 * 1000;

/** Polls npm until it serves name@version. No answer is asked again, as "not yet" is. */
async function waitUntilServed(npm, { name, version }, { pollMs, timeoutMs, sleep }) {
  const started = Date.now();
  for (let waited = 0; ; waited += pollMs) {
    let trouble = '';
    try {
      const served = npm.served(name, version);
      if (served?.version === version) return served;
    } catch (error) {
      trouble = ` (${error.message})`;
    }
    // By the clock too: an `npm view` that npm doesn't answer takes over a minute by itself.
    if (Math.max(waited, Date.now() - started) >= timeoutMs) {
      throw new Error(
        `npm still doesn't serve ${name}@${version} after ${Math.round(timeoutMs / 1000)} s${trouble}. ` +
          `It scans each version before letting it out, and can hold one back. Once "npm view ${name}@${version}" ` +
          'shows it, run the release again. If it never does, raise the version to the next minor.',
      );
    }
    await sleep(pollMs);
  }
}

/** Publishes one package, checks npm serves exactly its tarball, and tags it. Notes each step in `done`. */
async function releaseOne(p, { dir, sha, repository, npm, git, done, pollMs, timeoutMs, sleep }) {
  let commit = p.tagAt;
  if (p.action === 'publish') {
    const hadIt = npm.publish(path.join(dir, p.tarball), p.distTag) === false;
    done.push(hadIt ? 'npm had it from an earlier run' : `published as "${p.distTag}"`);
    const served = await waitUntilServed(npm, p, { pollMs, timeoutMs, sleep });
    if (served.integrity !== p.integrity) {
      throw new Error(`npm serves a different tarball for ${p.tag} than the one checked here`);
    }
    done.push('npm serves this tarball');
    commit = sha;
    if (hadIt) {
      // That run may have been another commit's: npm's provenance says whose.
      commit = await npm.provenanceCommit(p.name, p.version, repository);
      if (!commit || !git.isOnMain(commit)) {
        const untagged = `${p.tag} has no tag, and npm's provenance names no commit of main to give it one: tag it by hand.`;
        p.warning = [p.warning, untagged].filter(Boolean).join(' ');
        done.push('not tagged: see the warning');
        return;
      }
    }
  }
  const message = `${p.name} ${p.version}`;
  try {
    if (git.remoteHasTag(p.tag)) {
      done.push('the tag was there already');
      return;
    }
    git.tag(p.tag, commit, message);
    git.push(p.tag);
    done.push(`tagged ${short(commit)}`);
  } catch (error) {
    // GitHub refuses this job's token a tag on a commit whose workflows
    // differ from main's, as an older commit's can. A person can push it.
    const byHand =
      `git -c user.name=${TAGGER.name} -c user.email=${TAGGER.email} tag --annotate --no-sign ` +
      `'${p.tag}' -m '${message}' ${commit} && git push origin 'refs/tags/${p.tag}'`;
    const failed = `${p.tag} could not be tagged here (${error.message}). Tag it by hand: ${byHand}`;
    p.warning = [p.warning, failed].filter(Boolean).join(' ');
    done.push('not tagged: see the warning');
  }
}

/**
 * Publishes and tags what `assessed` says, in its order, and pushes what it
 * did onto `results` as it goes. Refused and blocked packages are left out.
 * The first thing that goes wrong with npm stops it: the packages after,
 * which may depend on that one, wait for a re-run. A tag that can't be
 * pushed is a warning, with the command to push it by hand, and the rest go on.
 */
export async function release({
  assessed,
  dir,
  sha,
  repository,
  npm,
  git,
  results = [],
  pollMs = 5000,
  timeoutMs = SERVED_WITHIN_MS,
  sleep,
}) {
  sleep ??= (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const todo = assessed.packages.filter(
    (p) => !p.refused && !p.blockedBy && (p.action === 'publish' || p.action === 'tag'),
  );
  // Fails before anything is published when the token doesn't work.
  if (todo.some((p) => p.action === 'publish')) npm.whoami();
  for (const [index, p] of todo.entries()) {
    const done = [];
    try {
      await releaseOne(p, { dir, sha, repository, npm, git, done, pollMs, timeoutMs, sleep });
    } catch (error) {
      results.push({ tag: p.tag, done: [...done, `stopped: ${error.message}`] });
      for (const later of todo.slice(index + 1)) results.push({ tag: later.tag, done: ['not reached'] });
      throw error;
    }
    results.push({ tag: p.tag, done });
  }
  return results;
}

// Npm and git ------------------------------------------------------------------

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

/** The commit npm's provenance attestations say a version was built from, when it is this repository's. */
export function provenanceCommitOf(attestations, repository) {
  for (const attestation of attestations?.attestations ?? []) {
    if (!String(attestation.predicateType).startsWith('https://slsa.dev/provenance/')) continue;
    try {
      const payload = Buffer.from(attestation.bundle.dsseEnvelope.payload, 'base64').toString('utf8');
      const source = JSON.parse(payload).predicate?.buildDefinition?.resolvedDependencies?.[0];
      const commit = source?.digest?.gitCommit;
      if (source?.uri?.startsWith(`git+https://github.com/${repository}@`) && /^[0-9a-f]{40}$/.test(commit)) {
        return commit;
      }
    } catch {
      // not a statement this can read
    }
  }
  return null;
}

/** Whether an address is npm's registry, over https: the only place the release fetches from. */
export function isNpmAddress(url) {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.host === 'registry.npmjs.org' &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

/**
 * Fetches from npm's registry, where an address in a version's metadata should point; nowhere
 * else. A version's files can be 404 after npm lists it: its servers say so again for about
 * five minutes to whoever asks, once anyone has asked too early. So they are asked for again,
 * for close to six.
 */
export async function fetchFromNpm(
  url,
  { get = fetch, tries = 36, pollMs = 10000, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) } = {},
) {
  if (!isNpmAddress(url)) throw new Error(`refusing to fetch from outside ${NPM_REGISTRY}`);
  for (let tried = 1; ; tried++) {
    const response = await get(url, { redirect: 'error' });
    if (response.ok) return response;
    const later = response.status === 404 || response.status >= 500;
    if (!later || tried >= tries) {
      throw new Error(`HTTP ${response.status} from ${NPM_REGISTRY}${new URL(url).pathname}`);
    }
    await sleep(pollMs);
  }
}

/** What npm said was wrong. (Its last line only says where the log is.) */
const troubleIn = (result) =>
  result.stderr
    .split('\n')
    .filter((line) => line.startsWith('npm error') && !line.includes('complete log'))
    .slice(0, 2)
    .join(' / ');

/** One field of a version's metadata on npm, or null. */
function viewField(name, version, field) {
  const result = run('npm', ['view', `${name}@${version}`, field, '--json', '--prefer-online']);
  if (result.status !== 0) {
    if (notFound(result)) return null;
    throw new Error(`npm view ${name}@${version} failed: ${troubleIn(result)}`);
  }
  return result.stdout.trim() ? JSON.parse(result.stdout) : null;
}

/** The npm registry, through the npm command. */
export const npmCli = {
  /** { versions, latest } of a package, or null when npm has never had it. */
  view(name) {
    const result = run('npm', ['view', name, 'versions', 'dist-tags', '--json', '--prefer-online']);
    if (result.status !== 0) {
      if (notFound(result)) return null;
      throw new Error(`npm view ${name} failed: ${troubleIn(result)}`);
    }
    const data = JSON.parse(result.stdout || '{}');
    return { versions: [].concat(data.versions ?? []), latest: data['dist-tags']?.latest ?? null };
  },
  /** { version, integrity } of the version npm serves, or null. */
  served(name, version) {
    const args = ['view', `${name}@${version}`, 'version', 'dist.integrity', '--json', '--prefer-online'];
    const result = run('npm', args);
    if (result.status !== 0) {
      if (notFound(result)) return null;
      throw new Error(`npm view ${name}@${version} failed: ${troubleIn(result)}`);
    }
    if (!result.stdout.trim()) return null;
    const data = JSON.parse(result.stdout);
    return { version: data.version, integrity: data['dist.integrity'] };
  },
  /** The commit npm's provenance for name@version names, or null. */
  async provenanceCommit(name, version, repository) {
    const url = viewField(name, version, 'dist.attestations')?.url;
    if (!url) return null;
    return provenanceCommitOf(await (await fetchFromNpm(url)).json(), repository);
  },
  /** A hash of the tar inside the tarball npm serves for name@version, or null. */
  async contentsOf(name, version) {
    const url = viewField(name, version, 'dist.tarball');
    if (!url) return null;
    const gzipped = Buffer.from(await (await fetchFromNpm(url)).arrayBuffer());
    return createHash('sha512').update(gunzipSync(gzipped)).digest('base64');
  },
  /** Throws unless the token works. Says nothing: npm's answer is the account's name. */
  whoami() {
    check('npm', ['whoami']);
  },
  /** Sends it, and returns true. False when npm has it from an earlier run. */
  publish(tarball, distTag) {
    // A tarball, so no package script runs: npm gets the bytes checked here.
    // Its output goes to the log, provenance links and all.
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
    const result = run('npm', args, { stdio: ['inherit', 'inherit', 'pipe'] });
    process.stderr.write(result.stderr);
    if (result.status === 0) return true;
    // It is still scanning it (409), or has let it out and doesn't list it yet (403). Whose it
    // was doesn't matter: what it serves is compared with this tarball next.
    if (/cannot publish over (?:the )?previously (?:staged|published) version/i.test(result.stderr)) return false;
    throw new Error(
      `npm publish ${path.basename(tarball)} failed (exit ${result.status}); its output is above`,
    );
  },
};

/** The repository at `root`, through the git command. */
export function gitCli(root) {
  const git = (args, options = {}) => run('git', args, { cwd: root, ...options });
  const mainNow = () => {
    const result = git(['rev-parse', '-q', '--verify', 'refs/remotes/origin/main']);
    if (result.status !== 0) {
      throw new Error(
        'there is no origin/main here to compare with: check out with the whole history (fetch-depth: 0)',
      );
    }
    return result.stdout.trim();
  };
  return {
    head: () => check('git', ['rev-parse', 'HEAD'], { cwd: root }).trim(),
    mainNow,
    /** Whether the commit is main's, as this clone fetched main. */
    isOnMain(commit) {
      const main = mainNow();
      return git(['merge-base', '--is-ancestor', commit, main]).status === 0;
    },
    message: (commit) => check('git', ['log', '-1', '--format=%B', commit], { cwd: root }),
    tagCommit(tag) {
      const result = git(['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`]);
      return result.status === 0 ? result.stdout.trim() : null;
    },
    remoteHasTag: (tag) =>
      check('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], { cwd: root }).trim() !== '',
    /** An annotated tag by TAGGER, never signed: a signature would carry the key of the machine that made it. */
    tag(tag, commit, message) {
      const env = { ...process.env, GIT_COMMITTER_NAME: TAGGER.name, GIT_COMMITTER_EMAIL: TAGGER.email };
      const config = [
        '-c',
        `user.name=${TAGGER.name}`,
        '-c',
        `user.email=${TAGGER.email}`,
        '-c',
        'tag.gpgSign=false',
      ];
      check('git', [...config, 'tag', '--annotate', '--no-sign', tag, '-m', message, commit], {
        cwd: root,
        env,
      });
    },
    push: (tag) => check('git', ['push', 'origin', `refs/tags/${tag}`], { cwd: root }),
  };
}

/** `yarn pack`, which writes workspace: ranges out as the versions they stand for. */
export const yarnPack = (packageDir, file) => check('yarn', ['pack', '--out', file], { cwd: packageDir });

// The command line -------------------------------------------------------------

const appendTo = (variable, text) => {
  if (process.env[variable]) appendFileSync(process.env[variable], `${text}\n`);
};

/** A GitHub Actions annotation: one line, with %, CR and LF escaped as the runner wants them. */
const annotate = (level, text) =>
  console.log(`::${level}::${String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);

const kilobytes = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;

/** Says what was decided and done: in the log, as annotations, and in the job summary. */
function report(assessed, verdict, { heading, nothing, dryRun = false, results = [], tarballs = false }) {
  const lines = assessed.packages.map((p) => {
    const result = results.find((r) => r.tag === p.tag);
    return result ? `${p.tag}: ${result.done.join(', ')}` : describe(p);
  });
  for (const line of lines) console.log(line);
  for (const p of refusedOf(assessed)) {
    for (const problem of p.action === 'fail' ? [p.reason] : p.problems)
      annotate('error', `${p.tag}: ${problem}`);
  }
  for (const p of assessed.packages) if (p.warning) annotate('warning', p.warning);
  for (const refusal of verdict.refusals) annotate('error', `Refusing to release: ${refusal}.`);
  const waiting = !verdict.refusals.length && verdict.waits.length;
  if (waiting) annotate('notice', `${nothing}: ${verdict.waits.join('; ')}.`);

  const summary = [`## ${heading} for ${short(assessed.sha)}${dryRun ? ' (dry run)' : ''}`, ''];
  summary.push('In release order, dependencies first:', '', ...lines.map((line) => `1. ${line}`), '');
  for (const p of assessed.packages) {
    const who = p.refused ? `**${p.tag}**` : `${p.tag} (not being published)`;
    for (const problem of p.problems) summary.push(`- ${who}: ${problem}`);
    if (p.warning) summary.push(`- ${p.warning}`);
  }
  if (verdict.refusals.length) summary.push(`- **Refused**: ${verdict.refusals.join('; ')}.`);
  if (waiting) summary.push('', `**${nothing}**: ${verdict.waits.join('; ')}.`);
  if (tarballs) {
    summary.push(
      '',
      "Publishing also needs the npm environment's NPM_TOKEN secret, which only the publish job sees.",
    );
    summary.push('', '### Tarballs', '');
    for (const p of assessed.packages) {
      const total = p.files.reduce((sum, f) => sum + f.size, 0);
      summary.push(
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
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendTo('GITHUB_STEP_SUMMARY', summary.join('\n'));
  else console.log(`\n${summary.join('\n')}`);
}

async function main([command, ...args]) {
  const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const env = process.env;
  const git = gitCli(root);
  const head = git.head();
  const sha = env.RELEASE_SHA || head;
  const mainHead = env.RELEASE_MAIN_HEAD || head;
  const repository = env.GITHUB_REPOSITORY || 'catchdotdev/js';
  const allowVersionJump = env.RELEASE_ALLOW_VERSION_JUMP === 'true';
  const repoPrivate = env.REPOSITORY_PRIVATE !== 'false';
  const where = () => {
    const mainNow = git.mainNow();
    return {
      onMain: git.isOnMain(sha),
      mainNow,
      mainNowSkipsCi: mainNow !== sha && SKIP_CI.test(git.message(mainNow)),
    };
  };
  const pacote = npmPacote(npmFolder(), mkdtempSync(path.join(os.tmpdir(), 'release-npm-cache-')));
  const common = { sha, repository, npm: npmCli, git, pacote, allowVersionJump };

  if (command === 'plan') {
    if (head !== sha)
      throw new Error(`this checkout is ${short(head)}, not ${short(sha)}, the commit to release`);
    const dryRun = env.RELEASE_DRY_RUN !== 'false';
    const out = path.resolve(option('--out') ?? 'release');
    const assessed = await plan({ root, out, pack: yarnPack, ...common });
    const saved = { sha, packages: assessed.packages.map(({ files, ...p }) => p) };
    writeFileSync(path.join(out, 'plan.json'), `${JSON.stringify(saved, null, 2)}\n`);
    const verdict = gate({ dryRun, sha, mainHead, ...where(), repoPrivate });
    report(assessed, verdict, {
      heading: 'Release plan',
      nothing: 'Nothing will be published',
      dryRun,
      tarballs: true,
    });
    // The publish job runs only for a real run of a public repository, and
    // fails there for a refused package. Otherwise, this job says so.
    const publishJobRuns = !dryRun && !repoPrivate;
    if (verdict.refusals.length || (!publishJobRuns && refusedOf(assessed).length)) process.exitCode = 1;
    return;
  }

  if (command === 'publish') {
    if (env.GITHUB_ACTIONS !== 'true') throw new Error('publish runs in the Release workflow only');
    if (head !== mainHead) throw new Error(`this checkout is ${short(head)}, not ${short(mainHead)}`);
    const dir = path.resolve(option('--dir') ?? 'release');
    const assessed = await assess({ root, dir, ...common });
    const verdict = gate({
      dryRun: false,
      sha,
      mainHead,
      ...where(),
      repoPrivate,
      tokenSet: Boolean(env.NODE_AUTH_TOKEN),
    });
    const planFile = path.join(dir, 'plan.json');
    const plannedSha = existsSync(planFile) ? readJson(planFile).sha : null;
    if (plannedSha !== sha)
      verdict.refusals.push(`the tarballs come from a plan of ${short(plannedSha)}, not ${short(sha)}`);
    const results = [];
    try {
      if (!verdict.refusals.length && !verdict.waits.length) {
        await release({ assessed, dir, sha, repository, npm: npmCli, git, results });
      }
    } finally {
      report(assessed, verdict, { heading: 'Release', nothing: 'Nothing was published', results });
    }
    if (verdict.refusals.length || refusedOf(assessed).length) process.exitCode = 1;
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
