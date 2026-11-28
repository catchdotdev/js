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
  `next-browser-test-v16`) runs its neighbour's tests against that version of the
  framework. Each run checks that it loaded the version it names.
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

## Publishing

See [CHANGELOG.md](CHANGELOG.md) for what has changed since the last release.

1. Bump the version in the package's `package.json`. If the new version is outside the
   range the other packages ask for (`"@catch.dev/core": "^1.0.5"` in theirs), update
   those ranges too, and run `yarn install`.
2. Publish in dependency order: `@catch.dev/core` first, then `@catch.dev/react`, then
   the rest. In each package's directory:

   ```bash
   npm publish
   ```

   `prepublishOnly` builds the package first. `npm pack --dry-run` shows what would be
   published without publishing it.

## License

Apache-2.0
