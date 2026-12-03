# catch.dev JavaScript SDKs

The JavaScript packages for [catch.dev](https://catch.dev).

| Package | For |
|---|---|
| [`@catch.dev/core`](packages/core) | Error tracking in browsers and Node.js. The packages below are built on it. |
| [`@catch.dev/browser-script`](packages/browser-script) | Error tracking as one script tag |
| [`@catch.dev/react`](packages/react) | React, with an error boundary |
| [`@catch.dev/next`](packages/next) | Next.js, browser and server |
| [`@catch.dev/express`](packages/express) | Express error-handling middleware |
| [`@catch.dev/nest`](packages/nest) | A NestJS exception filter |
| [`@catch.dev/feedback`](packages/feedback) | The in-app feedback widget: screenshot, annotate, send |

## Working on them

Node 22 and Yarn 4 (through Corepack).

```bash
corepack enable
yarn install
yarn build
yarn test
```

Each package has a test package next to it (`core-node-test`, `nest-test`, ...). The
tests import the package as it was built, so build before testing. Nothing in them
leaves the machine.

- A test package named for a version (`nest-test-v12`, `react-test-v19`,
  `next-browser-test-v16`) copies its neighbour's tests and runs them against that
  version of the framework. Each run checks that it loaded the version it names, and
  the versions of what that framework itself depends on.
- `packaging-test` loads the built packages the way an app does: `require()`, `import`,
  TypeScript, Jest, and the files npm would publish.

Five of them drive a real browser; install it once with:

```bash
yarn workspace @catch.dev/browser-script-test exec playwright install chromium
```

The feedback widget's browser tests are separate:

```bash
yarn workspace @catch.dev/feedback-test run test:e2e
```

## Releasing

Raising a package's version in a change merged to `main` is the decision to release it.
Once CI passes on `main`, the [Release workflow](.github/workflows/release.yml)
publishes every package whose version npm doesn't have yet. Several can go out
together.

1. Bump the version in the package's `package.json`, and set the range the other
   packages ask for to the version you are releasing (`"@catch.dev/core": "^1.1.0"`
   in theirs), then run `yarn install`. The packages are built and tested with each
   other as they are in this repository: a range that still admits an older release
   lets an app end up with a pair that does not load, so the release refuses one.
2. In [CHANGELOG.md](CHANGELOG.md), move the package's notes from "Unreleased" under
   a heading for its new version (`### @catch.dev/core 1.0.6`), in the same change.
3. Merge. Nothing else.

The workflow has two jobs. **plan** installs, builds and packs each package with
`yarn pack`, which writes `workspace:` ranges out as versions, runs every check, and
says what a release would do. It runs the dependencies' install and build scripts,
so it holds no credentials. **publish** installs nothing and takes only the tarballs
from plan: it checks out the commit itself, reads names, versions and order from it,
and runs every check on the tarballs again before npm publishes one, on what npm
itself makes of each: the tree and manifest the pacote inside npm reads. With
[`scripts/release.mjs`](scripts/release.mjs), package by package, dependencies first
(`@catch.dev/core`, then `@catch.dev/react`, then `@catch.dev/next`, ...):

- **Decides.** A version npm doesn't have is published; one it has is left alone. A
  release must be above every release on npm, a prerelease (`1.1.0-beta.0`, under the
  `next` dist-tag) above every version, and `latest` only ever moves up. After a
  package's first release, only its next patch, minor or major goes out (1.0.5 to
  1.0.6, 1.1.0 or 2.0.0, or a prerelease of one): a version that skips some is
  refused as a likely typo, unless the workflow is run by hand with
  `allow_version_jump`.
- **Checks the tarball.** Every member has exactly the header `yarn pack` writes (a
  plain file: no folders, links or extension headers, no name prefix) and sits under
  `package/`, named once. Tar readers differ on anything else, and npm strips the
  first folder of every member, whatever its name. Then the rest runs on the tree and
  manifest npm's own pacote reads, as `npm publish` will. Its `package.json` is
  exactly what `yarn pack` writes for this commit's (`workspace:` ranges written out
  as versions, and nothing else: no dependency, bin or script the commit lacks), and
  `README.md` and `LICENSE` are the commit's own. It holds `LICENSE`,
  `README.md` and `dist/`, every file `package.json` names, and nothing else;
  `dist/` holds only `.js`, `.cjs`, `.mjs`, `.d.ts` and `.map` files and
  `dist/cjs/package.json`, no test files. No
  `workspace:` range is left, no install script (`preinstall`, `install`,
  `postinstall`), no registry but npm's in `publishConfig`; source maps name their
  sources by relative paths; no email address but catch.dev's, no path inside a home
  folder, no GitHub address outside `catchdotdev`; catch.dev is the author and this
  repository the `repository`.
- **Publishes** the tarball with
  [provenance](https://docs.npmjs.com/generating-provenance-statements), waits until
  npm serves exactly it, then tags the commit `<name>@<version>`
  (`@catch.dev/core@1.0.5`), unsigned, as mecatchdev. npm scans
  each version before it lets it out. The first seven took one to five minutes each,
  and the run waits up to fifteen for each.

A package that can't be released holds back itself and whatever depends on it; the
rest go out, and the run fails, saying why. A run that stops partway can be re-run:
what npm has is skipped, and a version npm has without its tag gets one, at the
commit npm's provenance names. GitHub refuses the job's token a tag on a commit
whose workflow files differ from main's, as an older commit's can (catchdev-apple's
release run 46546276685: both `git push` and the REST API were refused). That is a
warning with the command to push the tag by hand, and the rest goes on. A package
changed since its version went out, with no version bump, is pointed out in the
run's summary.

It publishes nothing, without failing and saying why, until all of these hold:

- **The repository is public.** npm takes provenance only from public repositories,
  and GitHub Free has environments only for public ones. While it is private, the
  publish job doesn't run.
- **The `npm` environment is set up**, in Settings → Environments:
  1. New environment, named `npm`. If a run has created it already, open that one.
  2. Deployment branches and tags: **Selected branches and tags** → Add deployment
     branch or tag rule → Branch, `main`. Do this before the secret.
  3. Environment secret `NPM_TOKEN`: an npm granular access token made on the
     catch.dev npm account, never a personal one (npm shows the publishing account
     on every package page), with read and write access to the `@catch.dev` scope,
     allowed to bypass 2FA (CI can't answer a prompt). An environment secret, not a
     repository secret: only the publish job sees it.

  No repository or organization secret may be named `NPM_TOKEN`. A run would use it
  whenever the environment has none, and every branch's workflows could read it.

  The first run of the publish job creates the environment if it isn't there yet,
  with no rules, so set it up as soon as the repository is public.
- **The commit is `main`'s newest.** If `main` has moved on, the newer commit's CI
  run releases. A commit pushed with `[skip ci]` gets no CI run, so nothing releases
  until the next push to `main`.

**Dry run**: Actions → Release → Run workflow (dry run is on by default), or
`gh workflow run release.yml --ref <branch> -f dry_run=true`. It runs every check,
lists what would be published and tagged, and keeps the tarballs as the run's
`release` artifact. With dry run off, on `main`, it releases `main` as it is once CI
has passed there: the way to release without waiting for the next push. The release
script's own tests run in CI, and locally after `yarn build` with
`node --test scripts/release.test.mjs`.

**The token is a stopgap.** npm write tokens expire (7 days by default, 90 at most),
and npm plans to stop direct publishing with 2FA-bypass tokens around January 2027.
After the first release, when the packages exist on npm, its trusted publishing (OIDC,
no token) replaces it. For each package on npmjs.com: Settings → Trusted publisher →
GitHub Actions, `catchdotdev` / `js` / `release.yml`, environment `npm`. Then the
publish job needs npm 11.5.1 or later (Node 22.14 or later), and no `NODE_AUTH_TOKEN`
or token check, and the secret can go.

## License

Apache-2.0
