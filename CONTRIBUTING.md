# Contributing to Lockkeeper

Thanks for helping. Bugs and ideas go in [issues](../../issues/new/choose); questions go in Discussions. Never post a real key.

## Set up, build and test

You need Node 20 or newer.

```bash
npm ci
npm run typecheck
npm test            # vitest, includes an end-to-end run on real config files
npm run build       # out/extension.js and out/cli.js
npm run package     # the .vsix
npm pack --dry-run  # the npm package: the command line only
```

Press **F5** in VS Code to open a window with Lockkeeper loaded.

To keep a test away from your own configs and keychain, set `LOCKKEEPER_TEST_HOME` to an empty folder and `LOCKKEEPER_KEYCHAIN=file`. The file keychain is not encrypted: use made-up keys.

To try a build by hand with real tools, follow [docs/TESTING.md](docs/TESTING.md).

## Before you open a pull request

- `npm run typecheck` and `npm test` pass.
- A key never appears in an argument list, a log, an error message or a file.
- A change to how configs are written comes with a test that everything else in the file stays the same.
- New fields in `mcp.yaml` are documented in `docs/SPEC.md`.
- Add a line to CHANGELOG.md under "Unreleased".

## Code of conduct

Everyone taking part agrees to follow our [Code of Conduct](CODE_OF_CONDUCT.md).
