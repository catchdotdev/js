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
2. Say what changed in [CHANGELOG.md](CHANGELOG.md).
3. Merge. Nothing else.

The workflow takes the packages dependencies first (`@catch.dev/core`, then
`@catch.dev/react`, then `@catch.dev/next`, ...), with
[`scripts/release.mjs`](scripts/release.mjs):

- **Decides.** A version npm doesn't have is published; one it has is left alone; one
  lower than the newest on npm stops the release. A prerelease (`1.1.0-beta.0`) goes
  out under the `next` dist-tag, and `latest` only ever moves up.
- **Packs and checks.** `yarn pack` writes `workspace:` ranges out as versions. The
  tarball must hold `LICENSE`, `README.md`, `dist/` and every file `package.json`
  names, and nothing else; no `workspace:` range left; source maps that name their
  sources by relative paths; no email address but catch.dev's and no path inside a
  home folder; catch.dev as the author and this repository as `repository`.
- **Publishes** that tarball with
  [provenance](https://docs.npmjs.com/generating-provenance-statements), waits until
  npm serves exactly it, then tags the commit `<name>@<version>`
  (`@catch.dev/core@1.0.5`).

It publishes nothing, and says why, until the `NPM_TOKEN` secret is set and the
repository is public: npm takes provenance only from public repositories. A run that
fails partway can be re-run: what npm has is skipped, and a version npm has without
its tag gets the tag.

**Dry run**: Actions → Release → Run workflow (dry run is on by default), or
`gh workflow run release.yml --ref <branch> -f dry_run=true`. It runs every check,
lists what would be published and tagged, and keeps the tarballs as the run's
`release` artifact. With dry run off, on `main`, it releases `main` as it is once CI
has passed there: the way to release without waiting for the next push. The release
script's own tests run in CI, and locally after `yarn build` with
`node --test scripts/release.test.mjs`.

**Next: trusted publishing.** Once the packages exist on npm, npm's trusted
publishing (OIDC, no token) can replace `NPM_TOKEN`, and has to before about January
2027, when npm plans to stop direct publishing with 2FA-bypass tokens. For each package
on npmjs.com: Settings → Trusted publisher → GitHub Actions, `catchdotdev` / `js` /
`release.yml`. Then the publish job needs npm 11.5.1 or later (Node 22.14 or later),
and no `NODE_AUTH_TOKEN` or token check, and the secret can go.

## License

Apache-2.0
